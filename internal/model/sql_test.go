package model

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/ask-dipper/dipper/internal/item"
)

func sample() Program {
	fields := map[string]string{"id": "text", "n": "integer"}
	return Program{Inputs: map[string]Table{"t": {Fields: fields, Rows: []item.Item{{"id": "one", "n": json.Number("2")}}}}, Output: Schema{Fields: fields, Key: []string{"id"}}}
}

func TestReadOnlySQL(t *testing.T) {
	ctx := t.Context()
	p := sample()
	for _, statement := range []string{
		`SELECT 'x' AS id, COUNT(*) AS n FROM T`,
		`WITH c AS (SELECT 5 AS v) SELECT id, 1 AS n FROM t CROSS JOIN c`,
		`SELECT id, n FROM t WHERE id<>'a;b'`,
		"SELECT /*;*/ [id], `n` FROM t WHERE id<>'a'';b'; -- end;\n/* ; */",
		`SELECT "ID" AS id, n FROM T; -- note`,
	} {
		p.Code = statement
		if err := p.Check(ctx); err != nil {
			t.Errorf("check %s: %v", statement, err)
		}
		rows, err := p.Run(ctx)
		if err != nil || len(rows) != 1 {
			t.Errorf("%s: %v %v", statement, rows, err)
		}
	}
	for _, statement := range []string{
		`SELECT 'x' AS id, COUNT(*) AS n FROM sqlite_schema`,
		`SELECT 'x' AS id, COUNT(*) AS n FROM sqlite_master`,
		`SELECT 'x' AS id, COUNT(*) AS n FROM pragma_database_list`,
		`SELECT 'x' AS id, rowid AS n FROM t`,
		`SELECT id, n FROM t; /* more */ SELECT id,n FROM t`,
		`SELECT id, n FROM t; -- comment
 SELECT id,n FROM t`,
		`SELECT 'unterminated`,
		`SELECT id, n FROM t /*`,
	} {
		p.Code = statement
		if err := p.Check(ctx); err == nil {
			t.Errorf("accepted %s", statement)
		}
	}
}

func TestOutputKeys(t *testing.T) {
	p := sample()
	p.Code = "SELECT id, n FROM t"
	p.Output.Key = []string{"n"}
	table := p.Inputs["t"]
	table.Key = []string{"n"}
	table.Rows[0]["n"] = json.Number("9223372036854775807")
	p.Inputs["t"] = table
	rows, err := p.Run(t.Context())
	if err != nil || len(rows) != 1 || rows[0]["n"] != table.Rows[0]["n"] {
		t.Fatalf("integer key: %v %v", rows, err)
	}
	for _, kind := range []string{"text?", "integer?", "boolean"} {
		p.Output.Fields = map[string]string{"id": "text", "n": kind}
		if err := p.Check(t.Context()); err == nil || !strings.Contains(err.Error(), "key") {
			t.Errorf("accepted %q: %v", kind, err)
		}
	}
}

func TestOutputLimit(t *testing.T) {
	p := sample()
	table := p.Inputs["t"]
	table.Rows = make([]item.Item, 101)
	for i := range table.Rows {
		table.Rows[i] = item.Item{"id": "x", "n": json.Number("1")}
	}
	p.Inputs["t"] = table
	p.Code = "SELECT a.id, b.n FROM t a, t b"
	if rows, err := p.Run(t.Context()); err == nil || !strings.Contains(err.Error(), "too many results") || len(rows) > 0 {
		t.Fatalf("expected output limit, got %d rows, %v", len(rows), err)
	}
}

func TestDeadlineAfterFirstRow(t *testing.T) {
	p := sample()
	table := p.Inputs["t"]
	table.Rows = make([]item.Item, 40)
	for i := range table.Rows {
		table.Rows[i] = item.Item{"id": "x", "n": json.Number("1")}
	}
	p.Inputs["t"] = table
	p.Code = `SELECT 'fast' AS id, 1 AS n UNION ALL
 SELECT 'slow', SUM(a.n+b.n+c.n+d.n+e.n) FROM t a, t b, t c, t d, t e`
	ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	rows, err := p.Run(ctx)
	if !errors.Is(err, context.DeadlineExceeded) || len(rows) != 0 || time.Since(start) > 3*time.Second {
		t.Fatalf("expired query: %d rows, %v after %s", len(rows), err, time.Since(start))
	}
}
