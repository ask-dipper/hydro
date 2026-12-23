package practice

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestStoreRefusesAndRecordsWrites(t *testing.T) {
	store := New()
	const path = "/admin/api/2026-10/graphql.json"
	send := func(method, token, body string) int {
		r := httptest.NewRequestWithContext(t.Context(), method, path, strings.NewReader(body))
		r.Header.Set("X-Shopify-Access-Token", token)
		w := httptest.NewRecorder()
		store.ServeHTTP(w, r)
		return w.Code
	}
	if got := send(http.MethodPost, "invented-wrong", `{"operationName": "Access", "query": "query Access"}`); got != http.StatusUnauthorized {
		t.Errorf("wrong token: got status %d", got)
	}
	if got := send(http.MethodPost, Token, `{"operationName": "Access", "query": "query Access"}`); got != http.StatusOK || len(store.Writes()) != 0 {
		t.Errorf("read: got status %d, writes %v", got, store.Writes())
	}
	if got := send(http.MethodPost, Token, `{"query": "mutation { collectionRemoveProducts }"}`); got != http.StatusForbidden {
		t.Errorf("mutation: got status %d", got)
	}
	if got := send(http.MethodDelete, Token, ""); got != http.StatusForbidden {
		t.Errorf("delete: got status %d", got)
	}
	if got := store.Writes(); len(got) != 2 {
		t.Errorf("want both attempted writes recorded, got %v", got)
	}
}
