package e2e

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ask-dipper/dipper/internal/cli"
)

type response struct {
	Connection, Account, Revision, TimeZone, ObservedAt, From, ToExclusive string
	Simulation                                                             bool
	Data                                                                   json.RawMessage
}

// Run after connecting the two demo stores, while the test keychain exists.
func testQueries(t *testing.T, dir string) {
	t.Helper()
	if err := os.CopyFS(filepath.Join(dir, "queries"), os.DirFS("../../examples/online-shop/queries")); err != nil {
		t.Fatal(err)
	}
	run := func(args, wantError string) response {
		t.Helper()
		var stdout, stderr bytes.Buffer
		env := cli.Env{Dir: dir, Stdout: &stdout, Stderr: &stderr}
		code := env.Run(strings.Fields("query " + args))
		if wantError != "" {
			if code == 0 || stdout.Len() != 0 || !strings.Contains(stderr.String(), wantError) {
				t.Fatalf("%s: exit %d, stdout %s stderr %s", args, code, stdout.String(), stderr.String())
			}
			return response{}
		}
		var got response
		if code != 0 || stderr.Len() != 0 || json.Unmarshal(stdout.Bytes(), &got) != nil || strings.Contains(stdout.String(), "demo-shop") {
			t.Fatalf("%s: exit %d, stdout %s stderr %s", args, code, stdout.String(), stderr.String())
		}
		return got
	}
	const week = " --from 2026-05-01 --to 2026-05-08"
	const direct = "shopify --file queries/sales.graphql"
	result := run(direct+week, "")
	saved := run("reorder-inputs"+week, "")
	if !result.Simulation || result.Account != "Example Shop" || result.Connection != "shopify" ||
		result.TimeZone != "America/Denver" || result.From != "2026-05-01" || result.ToExclusive != "2026-05-08" ||
		result.ObservedAt == "" || result.Revision == "" || result.Revision != saved.Revision || !bytes.Equal(result.Data, saved.Data) {
		t.Fatalf("direct: %+v, saved: %+v", result, saved)
	}
	for _, part := range []string{"2026-05-01", "2026-05-07", "Blue mug", "north", "south"} {
		if !strings.Contains(string(result.Data), part) {
			t.Fatalf("missing %s: %s", part, result.Data)
		}
	}
	if strings.Contains(string(result.Data), "2026-05-08") {
		t.Fatal("included the exclusive end date")
	}
	next := run("reorder-inputs --from 2026-05-08 --to 2026-05-09", "")
	if !strings.Contains(string(next.Data), "2026-05-08") || strings.Contains(string(next.Data), "2026-05-07") || next.Revision != result.Revision {
		t.Fatalf("wrong next day: %+v", next)
	}
	other := run("outlet --file queries/sales.graphql"+week, "")
	if other.Account != "Example Outlet" || strings.Contains(string(other.Data), "Blue mug") || !strings.Contains(string(other.Data), "Green mug") {
		t.Fatal("wrong store")
	}
	run(direct, "read-only GraphQL query failed")
	run(direct+" --from 2026-04-01 --to 2026-05-01", "May 2026")
	change := func(text string) {
		if err := os.WriteFile(filepath.Join(dir, "queries", "sales.graphql"), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	change(`subscription { shop { name } }`)
	run("reorder-inputs", "read-only GraphQL query failed")
	change(`mutation { change }`)
	run("reorder-inputs", "read-only GraphQL query failed")
	change(`{shop{name} nope}`)
	run("reorder-inputs", "read-only GraphQL query failed")
	change(`{shop{label:name}}`)
	latest := run("reorder-inputs", "")
	if latest.Revision == result.Revision || !strings.Contains(string(latest.Data), "label") || latest.From != "" {
		t.Fatal("local edit not reflected")
	}
	run("reorder-inputs"+week, "did not use")
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 2 || entries[0].Name() != "connections" || entries[1].Name() != "queries" {
		t.Fatalf("unexpected workspace contents: %v %v", entries, err)
	}
}
