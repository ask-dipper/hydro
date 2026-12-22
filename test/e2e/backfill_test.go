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
}
