package model

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"

	"github.com/ask-dipper/dipper/internal/item"
)

// Program runs on one private in-memory database, never a workspace database.
type Program struct {
	SQL    string
	Inputs map[string]Table
	Output Schema
}

// Check catches errors in fields, output names and SQL before requesting data
// or prompting for access. Empty tables have the real column definitions.
func (p Program) Check(ctx context.Context) error {
	_, err := p.execute(ctx, true)
	return err
}

// Run validates all inputs and results before handing any rows to a caller.
func (p Program) Run(ctx context.Context) ([]item.Item, error) { return p.execute(ctx, false) }

const (
	maxRows       = 100000
	maxResultRows = 10000
	maxCells      = 1000000
	maxBytes      = 64 << 20
)

func (p Program) execute(parent context.Context, check bool) ([]item.Item, error) {
	statement, err := singleSelect(p.SQL)
	if err != nil {
		return nil, err
	}
	inputs := slices.Sorted(maps.Keys(p.Inputs))
	if len(inputs) == 0 || len(inputs) > 16 {
		return nil, errors.New("use between 1 and 16 named inputs")
	}
	if err := names(inputs); err != nil {
		return nil, err
	}
	if err := p.Output.validate(); err != nil {
		return nil, fmt.Errorf("output: %w", err)
	}
	if len(p.Output.Key) == 0 {
		return nil, errors.New("declare the output key fields")
	}
	ctx, cancel := context.WithTimeout(parent, 15*time.Second)
	defer cancel()
	db, err := sql.Open("sqlite", ":memory:?_dqs=0&_defensive=1&_pragma=trusted_schema(off)&_pragma=temp_store(memory)")
	if err != nil {
		return nil, err
	}
	defer func() { _ = db.Close() }()
	conn, err := db.Conn(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = conn.Close() }()
	if err := constrain(conn); err != nil {
		return nil, err
	}
	if err := p.populate(ctx, conn, inputs, check); err != nil {
		return nil, err
	}
	if err := p.readOnly(ctx, conn); err != nil {
		return nil, err
	}
	// Only a SELECT can be used as a subquery. The connection authorizer
	// independently checks every read and function, including inside a CTE.
	statement = "SELECT * FROM (\n" + statement + "\n)"
	if check {
		statement += " LIMIT 0"
	} else {
		// The driver only interrupts a running step through the first row.
		// Materialize the bounded result there, so work after a quick first
		// row (such as a second UNION arm) still observes the deadline.
		if _, err := sqlite.Limit(conn, sqlite3.SQLITE_LIMIT_LENGTH, 16<<10); err != nil {
			return nil, err
		}
		statement = fmt.Sprintf("WITH \"model result\" AS MATERIALIZED (%s LIMIT %d) SELECT * FROM \"model result\"", statement, maxResultRows+1)
	}
	rows, err := conn.QueryContext(ctx, statement)
	if err != nil {
		return nil, fmt.Errorf("cannot run read-only model SQL: %w", err)
	}
	defer func() { _ = rows.Close() }()
	result, err := p.Output.collect(rows, check)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return result, err
}

func constrain(conn *sql.Conn) error {
	for id, value := range map[int]int{
		sqlite3.SQLITE_LIMIT_ATTACHED:        0,
		sqlite3.SQLITE_LIMIT_LENGTH:          1 << 20,
		sqlite3.SQLITE_LIMIT_EXPR_DEPTH:      100,
		sqlite3.SQLITE_LIMIT_COMPOUND_SELECT: 16,
		sqlite3.SQLITE_LIMIT_COLUMN:          128,
		sqlite3.SQLITE_LIMIT_VARIABLE_NUMBER: 128,
	} {
		if _, err := sqlite.Limit(conn, id, value); err != nil {
			return err
		}
	}
	return nil
}

func (p Program) readOnly(ctx context.Context, conn *sql.Conn) error {
	if _, err := conn.ExecContext(ctx, "PRAGMA query_only=ON"); err != nil {
		return err
	}
	allowed := make(map[string]map[string]bool, len(p.Inputs))
	for name, table := range p.Inputs {
		columns := map[string]bool{"": true} // COUNT(*) need not read a specific column
		for field := range table.Fields {
			columns[strings.ToLower(field)] = true
		}
		allowed[strings.ToLower(name)] = columns
	}
	return conn.Raw(func(driver any) error {
		auth, ok := driver.(sqlite.AuthorizerRegisterer)
		if !ok {
			return errors.New("cannot enforce read-only model SQL")
		}
		return auth.RegisterAuthorizer(func(action sqlite.AuthorizerActionCode, first, second, db, _ string) sqlite.AuthorizerReturnCode {
			switch action {
			case sqlite.AuthSelect:
				return sqlite.AuthorizerOK
			case sqlite.AuthRead:
				name := strings.ToLower(first)
				if (db == "main" || db == "") && allowed[name][strings.ToLower(second)] {
					return sqlite.AuthorizerOK
				}
				// COUNT(*) or a constant join on a CTE may name the CTE
				// without accessing any physical column or database.
				if db == "" && second == "" && !strings.HasPrefix(name, "sqlite_") && !strings.HasPrefix(name, "pragma_") {
					return sqlite.AuthorizerOK
				}
			case sqlite.AuthFunction:
				switch strings.ToLower(second) {
				case "abs", "avg", "coalesce", "count", "ifnull", "instr", "length", "like", "lower", "ltrim", "max", "min", "nullif", "replace", "round", "rtrim", "substr", "substring", "sum", "trim", "typeof", "upper":
					return sqlite.AuthorizerOK
				}
			}
			return sqlite.AuthorizerDeny
		})
	})
}
