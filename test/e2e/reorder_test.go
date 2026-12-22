package e2e

import (
	"bytes"
	"os"
	"strings"
	"testing"

	"github.com/ask-dipper/dipper/internal/cli"
)

// Share the in-memory credential store with TestConnect. No network, real
// credentials or changes to the example workspace are needed.
func testReorder(t *testing.T, dir string) {
	t.Helper()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = root.Close() }()
	if err := root.Mkdir("routines", 0o700); err != nil {
		t.Fatal(err)
	}
	put := func(name, text string) {
		t.Helper()
		if err := root.WriteFile(name, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	get := func(name string) string {
		t.Helper()
		data, err := root.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	const (
		script      = "routines/reorder.py"
		routine     = "routines/reorder.yaml"
		destination = "connections/purchasing.yaml"
		document    = "queries/sales.graphql"
		saved       = "queries/reorder-inputs.yaml"
		file        = "orders.json"
	)
	for _, path := range []string{script, routine, destination, document, file} {
		data, err := os.ReadFile("../../examples/online-shop/" + path)
		if err != nil {
			t.Fatal(err)
		}
		put(path, string(data))
	}
	run := func(code int, command string, matches ...string) {
		t.Helper()
		var stdout, stderr bytes.Buffer
		env := cli.Env{Dir: dir, Stdout: &stdout, Stderr: &stderr}
		got := env.Run(strings.Fields(command))
		all := stdout.String() + stderr.String()
		if got != code || strings.Contains(all, "demo-shop") || strings.Contains(all, "unique-secret") {
			t.Fatalf("%s: exit %d, stdout %s stderr %s", command, got, stdout.String(), stderr.String())
		}
		for _, want := range matches {
			if !strings.Contains(all, want) {
				t.Fatalf("%s: missing %q in %s", command, want, all)
			}
		}
	}
	before := get(file)
	limit := get(destination)
	put(destination, strings.Replace(limit, "max: 50", "max: 23", 1))
	run(0, "reorder", "Blocked:", "most allowed is 23", "Nothing to suggest")
	run(0, "approvals", "Nothing is waiting")
	put(destination, limit)
	run(0, "reorder", "#1 v1", "Blue mug, 12 oz", "quantity: 24", "30 sold in 30 days after returns, 6 available across 2 location", "Skipped: Gift card", "Skipped: Sample bowl", "Period: 2026-05-01 through 2026-05-30 (America/Denver)", "Example Shop (shopify, simulation)", "Destination: orders.json (simulation)", "reorder-inputs, revision", "Proposal details and explanations are recorded")
	run(0, "reorder", "#1 v1", "Waiting for you: 1")
	run(0, "reject 1 --reason later", "Rejected #1")
	run(0, "reorder", "#2 v1")
	run(0, "approvals", "#2 v1", "Example Shop", "quantity: 24")
	for _, s := range []string{"demo-shop", "Tea towel", "Gift card", "Sample bowl", "locationId", "query ReorderInputs"} {
		if strings.Contains(get(".dipper/state.db"), s) {
			t.Fatalf("stored result data or credentials: %q", s)
		}
	}
	// Changing any one of the definition, read period or account invalidates
	// approval, even if a script could still produce the very same quantity.
	for _, edit := range []struct{ path, from, to string }{
		{document, "query ReorderInputs", "query Edited"},
		{saved, "shopify", "outlet"},
		{routine, "last_complete_days: 30", "last_complete_days: 29"},
		{routine, "query: reorder-inputs\nlast_complete_days: 30", "reads: purchasing"},
	} {
		orig := get(edit.path)
		put(edit.path, strings.Replace(orig, edit.from, edit.to, 1))
		run(1, "approve 2", "the input changed", "Run dipper reorder again")
		put(edit.path, orig)
	}
	orig := get(document)
	put(document, "mutation { change }")
	run(1, "approve 2", "could not recheck")
	put(document, orig)
	if get(file) != before {
		t.Fatal("wrote an unapproved or stale change")
	}
	// Reading another store doesn't disturb a pending proposal. Approving
	// does not execute the script a second time.
	run(0, "query outlet --file queries/sales.graphql --from 2026-05-01 --to 2026-05-08", "Green mug")
	source := get(script)
	put(script, "raise SystemExit(1)")
	run(0, "approve 2", "Done. Recorded as #2")
	put(script, source)
	run(1, "approve 2", "already approved")
	run(0, "history 2", "Example Shop (shopify, simulation)", "2026-05-01 through 2026-05-30", "Result: Made", "Full revision:", "quantity: 24")
	run(0, "history B1", "Result: Blocked", "most allowed is 23")
	run(0, "reorder", "already one with this name", "Nothing to suggest")
	if strings.Count(get(file), `"quantity": 24`) != 1 {
		t.Fatalf("expected the change once: %s", get(file))
	}
}
