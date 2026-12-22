package e2e

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/zalando/go-keyring"
)

type transport func(*http.Request) (*http.Response, error)

func (f transport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// Exercise the live path with a fake transport and test keychain. No request
// leaves this process, even if the connector accidentally uses the wrong host.
func testLive(t *testing.T, dir string, run func(int, string, string, ...string)) {
	t.Helper()
	fixture, err := os.ReadFile("fixtures/verify.json")
	if err != nil {
		t.Fatal(err)
	}
	readings, err := os.ReadFile("fixtures/readings.json")
	if err != nil {
		t.Fatal(err)
	}
	body := string(fixture)
	original := http.DefaultTransport
	defer func() { http.DefaultTransport = original }()
	calls := 0
	quantity := "3"
	var duringRead func()
	failNextPage := false
	http.DefaultTransport = transport(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Method != "POST" || r.URL.String() != "https://sample-store.myshopify.com/admin/api/2026-10/graphql.json" || r.Header.Get("X-Shopify-Access-Token") != "unique-secret" {
			t.Error("unexpected Shopify request")
		}
		h := make(http.Header)
		h.Set("X-Shopify-API-Version", "2026-10")
		doc, err := io.ReadAll(r.Body)
		if err != nil {
			return nil, err
		}
		data := body
		if strings.Contains(string(doc), "DipperCount") {
			data = `{"data":{"ordersCount":{"count":0,"precision":"EXACT"}}}`
		}
		if strings.Contains(string(doc), "DipperVariants") {
			if duringRead != nil {
				duringRead()
				duringRead = nil
			}
			data = strings.Replace(string(readings), `"quantity": 3`, `"quantity": `+quantity, 1)
			if failNextPage {
				if strings.Contains(string(doc), "continue-page") {
					data = `{"errors":[{"message":"unique-secret"}]}`
				} else {
					data = strings.Replace(data, `"hasNextPage": false,`, `"hasNextPage": true,`, 1)
				}
			}
		}
		return &http.Response{StatusCode: 200, Header: h, Body: io.NopCloser(strings.NewReader(data))}, nil
	})
	const command = "connect shopify --live --name sample"
	const domain = "sample-store.myshopify.com"
	run(1, "lowercase", command, "other.example")
	run(0, "Verified (live): Sample Store", command, domain, "unique-secret")
	run(0, "Sample Store  Read-only", "connections")
	run(1, "mode differs", "connect shopify --name sample")
	if calls != 1 {
		t.Fatalf("got %d verification requests before querying", calls)
	}
	contents, err := os.ReadFile(filepath.Join(dir, "connections", "sample.yaml"))
	if err != nil || strings.Contains(string(contents), "unique-secret") || !strings.Contains(string(contents), "simulation: false") {
		t.Fatal("unsafe or missing live definition")
	}
	service := "Dipper verified live accounts"
	keys, err := keyring.ListUsers(service)
	if err != nil || len(keys) != 1 {
		t.Fatalf("expected one account binding: %v", err)
	}
	entry, err := keyring.Get(service, keys[0])
	if err != nil || strings.Contains(entry, "unique-secret") {
		t.Fatal("live token persisted")
	}
	if err := os.WriteFile(filepath.Join(dir, "shop.graphql"), []byte("{shop{name}}"), 0o600); err != nil {
		t.Fatal(err)
	}
	const read = "query sample --file shop.graphql"
	run(1, "live sales periods", read+" --from 2026-05-01 --to 2026-05-08")
	if err := os.WriteFile(filepath.Join(dir, "invalid.graphql"), []byte("mutation { change }"), 0o600); err != nil {
		t.Fatal(err)
	}
	run(1, "read-only GraphQL query failed", "query sample --file invalid.graphql")
	run(1, "interactive terminal", read)
	run(0, `"simulation": false`, read, "unique-secret")
	body = strings.Replace(body, "/100", "/101", 1)
	run(1, "changed account", read, "unique-secret")
	body = strings.Replace(string(fixture), "read_locations", "write_files", 1)
	run(1, "permissions refused", read, "unique-secret")
	if calls != 4 {
		t.Fatalf("expected a fresh verification on every interactive read, got %d", calls)
	}
	// Changing what a connection can read requires an explicit verification.
	changed := strings.Replace(string(contents), "- inventory", "- inventory\n- orders", 1)
	workspace, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = workspace.Close() }()
	if err := workspace.WriteFile("connections/sample.yaml", []byte(changed), 0o600); err != nil {
		t.Fatal(err)
	}
	run(1, "no verified access", read)
	body = string(fixture)
	run(1, "missing Shopify permission read_orders", command, "unique-secret")
	body = strings.Replace(body, `{"handle":"read_locations"}`, `{"handle":"read_locations"},{"handle":"read_orders"},{"handle":"read_returns"},{"handle":"read_all_orders"}`, 1)
	run(0, "Verified (live)", command, "unique-secret")
	const sales = `query($from:String!, $to:String!){sales(from:$from,to:$to){date}}`
	if err := os.WriteFile(filepath.Join(dir, "days.graphql"), []byte(sales), 0o600); err != nil {
		t.Fatal(err)
	}
	run(0, `"sales": []`, "query sample --file days.graphql --from 2000-01-01 --to 2000-01-02", "unique-secret")
	for _, folder := range []string{"queries", "routines", "syncs", "models"} {
		if err := workspace.Mkdir(folder, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	for name, data := range map[string]string{
		"connections/basis.yaml": "type: json-file\nfile: basis.json\n",
		"basis.json":             `{"rows":[{"value":1}]}`,
		"models/current.yaml": `description: Read two sources
file: current.sql
inputs:
  basis:
    reads: basis
    collection: rows
    fields: { value: integer }
  first:
    query: latest
    collection: variants
    fields: { id: text }
output:
  fields: { id: text }
  key: [id]
`,
		"models/current.sql": "SELECT id FROM first CROSS JOIN basis WHERE value>0",
		"models/count.yaml": `description: Reuse an answer
file: count.sql
inputs:
  basis:
    reads: basis
    collection: rows
    fields: { value: integer }
  first:
    model: current
    fields: { id: text }
  second:
    query: latest
    collection: variants
    fields: { id: text }
output:
  fields: { name: text, n: integer }
  key: [name]
`,
		"models/count.sql": "SELECT 'entries' AS name, COUNT(*) AS n FROM first a JOIN second b ON a.id=b.id CROSS JOIN basis WHERE basis.value>0",
		"models/bad.yaml": `description: Invalid
file: bad.sql
inputs:
  first:
    query: latest
    collection: variants
    fields: { id: text }
output:
  fields: { name: text }
  key: [name]
`,
		"models/bad.sql":           "DROP TABLE first",
		"syncs/counts.yaml":        "query: latest\ncollection: variants\nkey: [id]\ndestination: local\n",
		"queries/latest.yaml":      "connection: sample\nfile: count.graphql\n",
		"queries/count.graphql":    "{variants{id inventory{available}}}",
		"connections/records.yaml": "type: json-file\nfile: records.json\nactions:\n  save:\n    add: readings\n    sets: [value]\n",
		"records.json":             `{"readings":[]}`,
		"routines/summarize.yaml":  "description: Summarize the inputs\nmodel: count\nproposes: records.save\nrun: python3 summarize.py\n",
		"routines/summarize.py": `import json,sys,os
raw=sys.stdin.read()
assert "unique-secret" not in raw + str(os.environ) and "PRIVATE_ENV" not in os.environ
report=json.loads(raw)
assert len(report["inputs"]) == 3
child = report["inputs"][1]["calculation"]
assert child["model"] == "current" and "data" not in child
assert child["inputs"][1]["observedAt"] == report["inputs"][2]["observedAt"]
json.dump({"proposals":[{"name":"summary","set":{"value":report["data"][0]["n"]},"reason":"summary","expected":"counted"}]},sys.stdout)
`,
		"routines/check-count.yaml": "description: Read the count\nquery: latest\nproposes: records.save\nrun: python3 check.py\n",
		"routines/check.py": `import json,sys,os
raw=sys.stdin.read()
assert "unique-secret" not in raw + str(os.environ) and "PRIVATE_ENV" not in os.environ
value=json.loads(raw)["data"]["variants"][0]["inventory"][0]["available"]
json.dump({"proposals":[{"name":"one","set":{"value":value},"reason":"counted","expected":"up to date"}]},sys.stdout)
`,
	} {
		if err := workspace.WriteFile(name, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	before := calls
	run(1, "read-only model SQL", "model bad")
	if calls != before {
		t.Fatal("asked for data before checking SQL")
	}
	run(0, `"n": 1`, "model count", "unique-secret")
	if calls != before+2 {
		t.Fatalf("expected one account check and one shared read, got %d requests", calls-before)
	}
	failNextPage = true
	run(1, "GraphQL errors", "model count", "unique-secret")
	failNextPage = false
	if _, err := workspace.Stat(".dipper"); !os.IsNotExist(err) {
		t.Fatal("query-backed model left local data")
	}
	run(1, "local copies of live services are disabled", "sync counts")
	run(1, "local copies of live services are disabled", "data counts")
	if _, err := workspace.Stat(".dipper/data"); !os.IsNotExist(err) {
		t.Fatal("unexpected stored data")
	}
	t.Setenv("PRIVATE_ENV", "unique-secret")
	failNextPage = true
	run(1, "GraphQL errors", "check-count", "unique-secret")
	run(0, "Nothing is waiting", "approvals")
	failNextPage = false
	run(0, "Sample Store (sample, live)", "check-count", "unique-secret", "")
	run(0, "Nothing approved or reserved", "approvals --check 1", "unique-secret")
	quantity = "5"
	run(1, "input changed", "approvals --check 1", "unique-secret")
	run(1, "input changed", "approve 1", "unique-secret")
	quantity = "3"
	failNextPage = true
	run(1, "could not recheck", "approve 1", "unique-secret")
	if data, err := workspace.ReadFile("records.json"); err != nil || string(data) != `{"readings":[]}` {
		t.Fatal("wrote despite changed or incomplete data")
	}
	failNextPage = false
	run(0, "Done. Recorded as #1", "approve 1", "unique-secret")
	run(0, "Model: count", "summarize", "unique-secret", "")
	run(0, "Sample Store (sample, live)", "history 2")
	originalRows := readings
	readings = []byte(strings.Replace(string(readings), `"id": "one"`, `"id": "two"`, 1))
	run(1, "input changed", "approve 2", "unique-secret")
	readings = originalRows
	failNextPage = true
	run(1, "could not recheck count", "approvals --check 2", "unique-secret")
	run(1, "could not recheck count", "approve 2", "unique-secret")
	failNextPage = false
	// The file sorts before the simulated transport's query. A change
	// during that later read must be caught even if the SQL count is stable.
	editBasis := func(text string) {
		if err := workspace.WriteFile("basis.json", []byte(text), 0o600); err != nil {
			t.Error(err)
		}
	}
	duringRead = func() { editBasis(`{"rows":[{"value":2}]}`) }
	run(1, "input basis changed during the calculation", "approve 2", "unique-secret")
	if contents, err := workspace.ReadFile("records.json"); err != nil || strings.Contains(string(contents), "summary") {
		t.Fatal("used a stale local input")
	}
	editBasis(`{"rows":[{"value":1}]}`)
	duringRead = func() { editBasis(`{"rows":[{"value":1,"other":2}]}`) }
	run(0, "Done. Recorded as #2", "approve 2", "unique-secret")
	for _, file := range []string{".dipper/state.db", "records.json"} {
		if data, err := workspace.ReadFile(file); err != nil || strings.Contains(string(data), "unique-secret") {
			t.Fatal("missing file or stored live credential")
		}
	}
}
