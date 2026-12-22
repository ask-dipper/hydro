package model

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/ask-dipper/dipper/internal/item"
)

func (p Program) populate(ctx context.Context, conn *sql.Conn, names []string, check bool) error {
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	cells, remaining := 0, maxBytes
	for _, name := range names {
		table := p.Inputs[name]
		if err := table.Validate(); err != nil {
			return fmt.Errorf("input %s: %w", name, err)
		}
		if check {
			table.Rows = nil
		} else {
			cells += len(table.Rows) * len(table.Fields)
			if len(table.Rows) > maxRows || cells > maxCells {
				return errors.New("too much data for a local model; reduce the input rows or fields")
			}
			if err := table.check(table.Rows); err != nil {
				return fmt.Errorf("input %s: %w", name, err)
			}
		}
		if err := table.load(ctx, tx, name, &remaining); err != nil {
			return fmt.Errorf("input %s: %w", name, err)
		}
	}
	return tx.Commit()
}

// Table and field names have passed the identifier check. Values are always
// bound parameters, never part of the statement.
func (t Table) load(ctx context.Context, tx *sql.Tx, name string, remaining *int) error {
	columns := t.columns()
	declarations := make([]string, len(columns))
	for i, col := range columns {
		affinity := "INTEGER"
		if strings.TrimSuffix(t.Fields[col], "?") == "text" {
			affinity = "TEXT"
		}
		declarations[i] = `"` + col + `" ` + affinity
	}
	create := `CREATE TABLE "` + name + `" (` + strings.Join(declarations, ",") + `) STRICT` //nolint:gosec // identifiers validated by names; types are constants
	if _, err := tx.ExecContext(ctx, create); err != nil {
		return err
	}
	if len(t.Rows) == 0 {
		return nil
	}
	insert := `INSERT INTO "` + name + `" VALUES (?` + strings.Repeat(",?", len(columns)-1) + `)` //nolint:gosec // validated identifier and placeholders only
	stmt, err := tx.PrepareContext(ctx, insert)
	if err != nil {
		return err
	}
	defer func() { _ = stmt.Close() }()
	args := make([]any, len(columns))
	for n, row := range t.Rows {
		for i, col := range columns {
			v, exists := row[col]
			value, ok := inputValue(v, t.Fields[col])
			if !exists || !ok {
				return fmt.Errorf("row %d needs %s (%s)", n+1, col, t.Fields[col])
			}
			if text, ok := value.(string); ok {
				*remaining -= len(text)
				if *remaining < 0 {
					return errors.New("input text exceeds 64 MiB")
				}
			}
			args[i] = value
		}
		if _, err := stmt.ExecContext(ctx, args...); err != nil {
			return fmt.Errorf("cannot load row %d: %w", n+1, err)
		}
	}
	return nil
}

// Collect checks the complete output of a query, including its names, types,
// row count and keys. The caller owns rows and must close it.
func (s Schema) Collect(rows *sql.Rows) ([]item.Item, error) {
	return s.collect(rows, false)
}

func (s Schema) collect(rows *sql.Rows, check bool) ([]item.Item, error) {
	columns, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	actual := slices.Clone(columns)
	slices.Sort(actual)
	if !slices.Equal(s.columns(), actual) {
		return nil, fmt.Errorf("expected output fields %s; SQL returned %s", strings.Join(s.columns(), ", "), strings.Join(columns, ", "))
	}
	values := make([]any, len(columns))
	pointers := make([]any, len(columns))
	for i := range pointers {
		pointers[i] = &values[i]
	}
	result := []item.Item{}
	remaining := maxBytes
	for rows.Next() {
		if len(result) >= maxResultRows || (len(result)+1)*len(columns) > maxCells {
			return nil, errors.New("too many results for a local model; reduce the output rows or fields")
		}
		if err := rows.Scan(pointers...); err != nil {
			return nil, err
		}
		row := make(item.Item, len(columns))
		for i, col := range columns {
			value, ok := outputValue(values[i], s.Fields[col])
			if !ok {
				return nil, fmt.Errorf("output row %d needs %s (%s)", len(result)+1, col, s.Fields[col])
			}
			if text, ok := value.(string); ok {
				remaining -= len(text)
				if remaining < 0 {
					return nil, errors.New("output text exceeds 64 MiB")
				}
			}
			row[col] = value
		}
		result = append(result, row)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if !check {
		if err := s.check(result); err != nil {
			return nil, fmt.Errorf("output: %w", err)
		}
	}
	return result, nil
}
