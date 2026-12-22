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
	body := string(fixture)
	original := http.DefaultTransport
	defer func() { http.DefaultTransport = original }()
	calls := 0
	http.DefaultTransport = transport(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Method != "POST" || r.URL.String() != "https://sample-store.myshopify.com/admin/api/2026-10/graphql.json" || r.Header.Get("X-Shopify-Access-Token") != "unique-secret" {
			t.Error("unexpected Shopify request")
		}
		h := make(http.Header)
		h.Set("X-Shopify-API-Version", "2026-10")
		return &http.Response{StatusCode: 200, Header: h, Body: io.NopCloser(strings.NewReader(body))}, nil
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
}
