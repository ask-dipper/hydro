package e2e

import (
	"bytes"
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/ask-dipper/dipper/internal/cli"
)

// Reuse only the in-memory connection set up by TestConnect.
func testBackfill(t *testing.T, dir string) {
	t.Helper()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = root.Close() }()
	definition, err := root.ReadFile("syncs/sales.yaml")
	if err != nil {
		t.Fatal(err)
	}
	put := func(def string) {
		t.Helper()
		if err := root.WriteFile("syncs/period.yaml", []byte(def), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	put(string(definition))
	run := func(code int, args string, want ...string) string {
		t.Helper()
		var out, diagnostics bytes.Buffer
		env := cli.Env{Dir: dir, Stdout: &out, Stderr: &diagnostics}
		exit := env.Run(strings.Fields(args))
		both := out.String() + diagnostics.String()
		if exit != code || code != 0 && out.Len() != 0 {
			t.Fatalf("%s: exit %d: %s", args, exit, both)
		}
		for _, part := range want {
			if !strings.Contains(both, part) {
				t.Fatalf("%s: missing %q in %s", args, part, both)
			}
		}
		return out.String()
	}
	data := func(command string) string {
		t.Helper()
		var result response
		raw := run(0, command)
		if err := json.Unmarshal([]byte(raw), &result); err != nil {
			t.Fatal(err)
		}
		return string(result.Data)
	}
	run(2, "sync period --from 2026-05-08", "use --from")
	run(2, "sync period --file other", "Use dipper sync")
	run(2, "sync spending --from 2026-05-01 --to 2026-05-05", "does not keep dated history")
	run(0, "sync period --from 2026-05-08 --to 2026-05-31", "version 1: 1 record", "Coverage: 2026-05-08 to 2026-05-31")
	first := run(0, "data period", `"observedAt"`, `"coverage"`)
	run(1, "sync period --from 2026-05-01 --to 2026-05-04", "leave a gap")
	run(1, "sync period --from 2026-04-01 --to 2026-05-08", "May 2026 only")
	run(1, "sync period --from 2026-05-08 --to 2026-06-01", "only complete days")
	run(1, "data period", "choose a successful")
	if current := run(0, "data period --version 1"); first != current {
		t.Fatal("failed fill changed earlier version")
	}
	run(0, "sync period --from 2026-05-01 --to 2026-05-08", "version 2: 4 records", "Coverage: 2026-05-01 to 2026-05-31")
	summary := run(0, "data period --compare 1 2", "1 unchanged", "Only in version 2: 3", "The periods differ", "2026-05-08 to 2026-05-31", "2026-05-01 to 2026-05-31")
	if strings.Contains(summary, "variantId") {
		t.Fatal("summary included a record")
	}
	run(0, "data period --compare 1 2 --values", `Only in version 2: {"date":"2026-05-01","variantId":"v1"}`)
	full := data("data sales --version 1")
	if data("data period") != full {
		t.Fatal("backfill differs from full refresh")
	}
	for range 2 {
		run(0, "sync period --from 2026-05-03 --to 2026-05-15", "4 records")
	}
	if data("data period") != full || run(0, "data period --version 1") != first {
		t.Fatal("overlap duplicated or replaced earlier data")
	}
	run(0, "syncs period", "version 4 (retained)", "2026-05-01 to 2026-05-31", "failed  checking existing coverage")
	run(0, "sync period", "version 5: 4 records")
	if data("data period") != full {
		t.Fatal("default window did not preserve results")
	}
	put(strings.Replace(string(definition), "[date, variantId]", "[variantId, date]", 1))
	run(1, "sync period", "use a new sync name")
	put(strings.Replace(string(definition), "collection: sales", "collection: variants", 1))
	run(1, "sync period", "does not report dated history")
	put(strings.Replace(string(definition), "[date, variantId]", "[variantId]", 1))
	run(1, "sync period", "a key including that field")
	// An empty new slice must not pass a nonempty check just because a
	// previous version has other dates. Keep only the requested columns.
	projected := string(definition) + "\nfields: {date: text, variantId: text, fulfilled: integer}\nrequire_rows: true\n"
	if err := root.WriteFile("syncs/selected.yaml", []byte(projected), 0o600); err != nil {
		t.Fatal(err)
	}
	run(0, "sync selected --from 2026-05-01 --to 2026-05-09", "version 1: 4 records")
	run(1, "sync selected --from 2026-05-09 --to 2026-05-11", "expected at least one record")
	run(1, "data selected", "latest attempt is failed")
	run(0, "sync selected --from 2026-05-08 --to 2026-05-11", "version 2: 4 records")
	for _, version := range []string{"1", "2"} {
		body := data("data selected --version " + version)
		if strings.Contains(body, "returned") || !strings.Contains(body, "fulfilled") {
			t.Fatalf("wrong fields retained in %s", version)
		}
	}
	// Tightening a rule later cannot rely on other dates hiding an empty
	// batch. Replacing all the affected days restores a usable history.
	write := func(name, body string) {
		t.Helper()
		if err := root.WriteFile(name, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	loose := strings.Replace(projected, "require_rows: true", "require_rows: false", 1)
	write("syncs/selected.yaml", loose)
	run(0, "sync selected --from 2026-05-11 --to 2026-05-13", "version 3: 4 records")
	write("syncs/selected.yaml", projected)
	if err := root.MkdirAll("models", 0o700); err != nil {
		t.Fatal(err)
	}
	write("models/chosen.yaml", `description: The retained range
file: chosen.sql
inputs:
  periods:
    sync: selected
    version: 3
    fields: {date: text, variantId: text}
output:
  key: [date, variantId]
  fields: {date: text, variantId: text}
`)
	write("models/chosen.sql", "SELECT date, variantId FROM periods ORDER BY date,variantId")
	run(1, "data selected", "2026-05-11 to 2026-05-13", "refresh")
	run(1, "data selected --version 3", "2026-05-11 to 2026-05-13")
	run(1, "data selected --compare 1 3 --values", "2026-05-11 to 2026-05-13")
	run(1, "model chosen", "2026-05-11 to 2026-05-13")
	run(1, "sync selected --from 2026-05-08 --to 2026-05-12", "2026-05-12 to 2026-05-13")
	run(0, "sync selected --from 2026-05-08 --to 2026-05-13", "version 4: 4 records")
	// The last retained piece from a nonempty batch can have no rows.
	run(0, "sync selected --from 2026-05-08 --to 2026-05-09", "version 5: 4 records")
	run(0, "data selected", `"version": 5`)
	run(1, "model chosen", "2026-05-11 to 2026-05-13")
	put(strings.Replace(projected, "date: text", "date: integer", 1))
	run(1, "sync period", "date_field must be declared as text")
}
