package sqlite

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"maps"
	"os"
	"slices"
	"strings"
	"time"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
	"modernc.org/sqlite/vfs"

	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/query"
)

var errRead = errors.New("cannot read the complete published view; check its definition, fields and SQLite limits")

func (r reader) read(parent context.Context) (query.Result, error) {
	var empty query.Result
	ctx, cancel := context.WithTimeout(parent, 15*time.Second)
	defer cancel()
	root, err := os.OpenRoot(r.dir)
	if err != nil {
		return empty, errFile
	}
	defer func() { _ = root.Close() }()
	p, err := openPublished(root, r.file)
	if err != nil {
		return empty, err
	}
	defer func() { _ = p.file.Close() }()
	name, files, err := vfs.New(p)
	if err != nil {
		return empty, errRead
	}
	defer func() { _ = files.Close() }()
	db, err := sql.Open("sqlite", "file:source.db?mode=ro&vfs="+name+"&_defensive=1&_dqs=0&_pragma=trusted_schema(off)&_pragma=query_only(on)&_pragma=temp_store(memory)")
	if err != nil {
		return empty, errRead
	}
	defer func() { _ = db.Close() }()
	conn, err := db.Conn(ctx)
	if err != nil {
		return empty, errRead
	}
	defer func() { _ = conn.Close() }()
	if err := restrict(conn); err != nil {
		return empty, errRead
	}
	definition, err := r.definition(ctx, conn)
	if err != nil {
		return empty, err
	}
	// Apply the report row limit after reading the schema. A definition in
	// the same file can legitimately be longer than a whole report row.
	if _, err := sqlite.Limit(conn, sqlite3.SQLITE_LIMIT_LENGTH, 16<<10); err != nil {
		return empty, errRead
	}
	data, err := r.selectRows(ctx, conn)
	if ctx.Err() != nil {
		return empty, ctx.Err()
	}
	if err != nil {
		return empty, err
	}
	current, err := inspect(root, r.file)
	if err != nil || !p.same(current) {
		return empty, errors.New("the published file changed during the read; run again")
	}
	return query.Result{Data: data, Definition: definition}, nil
}

// Include the schema in the definition fingerprint. An equivalent edit to
// an underlying view can change the meaning of an unchanged row. Never
// print or store the SQL, which can itself contain private information.
func (r reader) definition(ctx context.Context, conn *sql.Conn) (string, error) {
	rows, err := conn.QueryContext(ctx, `SELECT type, name, sql FROM main.sqlite_schema WHERE type IN ('table','view') ORDER BY name LIMIT 10001`)
	if err != nil {
		return "", errRead
	}
	defer func() { _ = rows.Close() }()
	h := sha256.New()
	found := false
	count, remaining := 0, 4<<20
	for rows.Next() {
		var kind, name, statement string
		if rows.Scan(&kind, &name, &statement) != nil {
			return "", errRead
		}
		count++
		remaining -= len(statement) + len(name)
		if count > 10000 || remaining < 0 {
			return "", errRead
		}
		if name == r.view && kind == "view" {
			found = true
		}
		_, _ = fmt.Fprintf(h, "%d:%s%d:%s", len(name), name, len(statement), statement)
	}
	if rows.Err() != nil {
		return "", errRead
	}
	if !found {
		return "", errors.New("the declared view is missing or is not a view")
	}
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}

func (r reader) selectRows(ctx context.Context, conn *sql.Conn) ([]byte, error) {
	fields := slices.Sorted(maps.Keys(r.schema.Fields))
	// Unary + is a SQLite no-op. Returning an expression strips the declared
	// type so the driver doesn't convert date-like text into a time.Time.
	for i, field := range fields {
		fields[i] = `+"` + field + `" AS "` + field + `"`
	}
	// Names are validated as bare identifiers before opening the file. The only
	// SQL accepted from the publisher is the view itself, never a query file.
	statement := `WITH "selected rows" AS MATERIALIZED (SELECT ` + strings.Join(fields, ",") + ` FROM main."` + r.view + `" LIMIT 10001) SELECT * FROM "selected rows" ORDER BY "` + strings.Join(r.schema.Key, `","`) + `"` //nolint:gosec // identifiers are validated and quoted
	rows, err := conn.QueryContext(ctx, statement)
	if err != nil {
		return nil, errRead
	}
	defer func() { _ = rows.Close() }()
	records, err := r.schema.Collect(rows)
	if err != nil {
		// The driver may include data from the publisher's SQL in its errors.
		if rows.Err() != nil {
			return nil, errRead
		}
		return nil, fmt.Errorf("published view %s: %w", r.view, err)
	}
	return item.Encode(map[string][]item.Item{r.view: records})
}

func restrict(conn *sql.Conn) error {
	for id, n := range map[int]int{sqlite3.SQLITE_LIMIT_ATTACHED: 0, sqlite3.SQLITE_LIMIT_LENGTH: 4 << 20, sqlite3.SQLITE_LIMIT_EXPR_DEPTH: 100, sqlite3.SQLITE_LIMIT_COMPOUND_SELECT: 16} {
		if _, err := sqlite.Limit(conn, id, n); err != nil {
			return err
		}
	}
	return conn.Raw(func(driver any) error {
		auth, ok := driver.(sqlite.AuthorizerRegisterer)
		if !ok {
			return errRead
		}
		return auth.RegisterAuthorizer(func(action sqlite.AuthorizerActionCode, _, second, db, _ string) sqlite.AuthorizerReturnCode {
			switch action {
			case sqlite.AuthSelect:
				return sqlite.AuthorizerOK
			case sqlite.AuthRead:
				if db == "main" || db == "" {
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
