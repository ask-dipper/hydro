package shopify

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// answers replies to each operation with a fixed body.
func answers(t *testing.T, variants string) *Store {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := new(strings.Builder)
		_ = r.Write(body)
		reply := variants
		switch {
		case strings.Contains(body.String(), `"operationName":"Access"`):
			reply = `{"data": {"currentAppInstallation": {"accessScopes": []}, "collection": {"id": "c", "title": "C"}}}`
		case strings.Contains(body.String(), `"operationName":"Products"`):
			reply = `{"data": {"collection": {"products": {"nodes": [{"id": "p", "title": "P"}], "pageInfo": {"hasNextPage": false}}}}}`
		}
		_, _ = w.Write([]byte(reply))
	}))
	t.Cleanup(server.Close)
	store, err := New(server.URL, "gid://shopify/Collection/1", "invented", false)
	if err != nil {
		t.Fatal(err)
	}
	return store
}

func variant(policy, tracked, moreLocations string) string {
	return `{"data": {"product": {"variants": {"nodes": [{"id": "v", "title": "V", "inventoryPolicy": "` + policy + `",
		"inventoryItem": {"tracked": ` + tracked + `, "inventoryLevels": {
			"nodes": [{"location": {"id": "l", "name": "L"}, "quantities": [{"name": "available", "quantity": 0}]}],
			"pageInfo": {"hasNextPage": ` + moreLocations + `}}}}], "pageInfo": {"hasNextPage": false}}}}}`
}

func TestUntrackedStockIsMissing(t *testing.T) {
	got, err := answers(t, variant("DENY", "false", "false")).Stock(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if count := got.Products[0].Variants[0].Counts[0]; count.Available != nil {
		t.Errorf("Shopify's number for untracked stock was used: %d", *count.Available)
	}
}

func TestUnknownPolicyCountsAsPreorder(t *testing.T) {
	got, err := answers(t, variant("NEW_POLICY", "true", "false")).Stock(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if !got.Products[0].Variants[0].Preorder {
		t.Error("an unknown policy should not be treated as refusing orders")
	}
}

func TestUnusableAnswers(t *testing.T) {
	for name, test := range map[string]struct{ variants, want string }{
		"too many locations": {variant("DENY", "true", "true"), "more locations"},
		"product deleted":    {`{"data": {"product": null}}`, "disappeared"},
		"no next page":       {`{"data": {"product": {"variants": {"nodes": [], "pageInfo": {"hasNextPage": true}}}}}`, "next page"},
		"partial data":       {`{"data": {"product": null}, "errors": [{"message": "invented-detail"}]}`, "rejected"},
		"permission":         {`{"errors": [{"extensions": {"code": "ACCESS_DENIED"}}]}`, "missing a permission"},
	} {
		t.Run(name, func(t *testing.T) {
			got, err := answers(t, test.variants).Stock(t.Context())
			if err == nil || got.Complete || !strings.Contains(err.Error(), test.want) {
				t.Fatalf("want an error containing %q, got %+v, %v", test.want, got, err)
			}
			if strings.Contains(err.Error(), "invented-detail") {
				t.Errorf("the store's own error text was repeated: %v", err)
			}
		})
	}
}

func TestReorderedCollectionIsNotUsed(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"data": {"collection": {"id": "c", "title": "C", "products": {
			"nodes": [{"id": "p", "title": "P"}, {"id": "p", "title": "P"}], "pageInfo": {"hasNextPage": false}}}}}`))
	}))
	defer server.Close()
	store, err := New(server.URL, "gid://shopify/Collection/1", "invented", false)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := store.Stock(t.Context()); err == nil || got.Complete || !strings.Contains(err.Error(), "changed during the read") {
		t.Fatalf("want the read refused, got %+v, %v", got, err)
	}
}
