// Package practice is an invented store that answers like Shopify. Use it in
// tests and demos. It never contacts a real shop.
package practice

import (
	"encoding/json/v2"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
)

// Invented values that a connection to a fresh store needs.
const (
	Token      = "practice-token"
	Collection = "gid://shopify/Collection/1001"
)

// pageSize is small so that ordinary reads need several pages.
const pageSize = 2

type level struct {
	location  string
	available *int
}

type variant struct {
	title, policy string
	tracked       bool
	levels        []level
}

type product struct {
	title    string
	variants []variant
}

// Store is safe for concurrent use. Create one with New.
type Store struct {
	mu        sync.Mutex
	products  []product
	scopes    []string
	revoked   bool
	throttled bool
	breakAt   string
	writes    []string
}

// New returns a store with the same four products every time.
func New() *Store {
	n := func(i int) *int { return &i }
	const main, second = "Main Warehouse", "Harbour Shop"
	v := func(title, policy string, atMain, atSecond *int) variant {
		return variant{title, policy, true, []level{{main, atMain}, {second, atSecond}}}
	}
	return &Store{
		scopes: []string{"read_products", "read_inventory", "read_locations"},
		products: []product{
			{"Coral Tee", []variant{v("Small", "DENY", n(0), n(0)), v("Medium", "DENY", n(0), n(-1)), v("Large", "DENY", n(0), n(0))}},
			{"Drift Hoodie", []variant{v("One size", "CONTINUE", n(0), n(0))}},
			{"Kelp Cap", []variant{v("One size", "DENY", n(0), nil)}},
			{"Tide Shorts", []variant{v("Small", "DENY", n(0), n(0)), v("Medium", "DENY", n(0), n(3))}},
		},
	}
}

// Revoke makes the store refuse its token from now on.
func (s *Store) Revoke() { s.set(func() { s.revoked = true }) }

// Grant replaces the token's permissions.
func (s *Store) Grant(scopes ...string) { s.set(func() { s.scopes = scopes }) }

// Throttle refuses the next request as too busy.
func (s *Store) Throttle() { s.set(func() { s.throttled = true }) }

// BreakAt drops the connection whenever a request asks for this page of
// "Products" or "Variants", for example "Products 2".
func (s *Store) BreakAt(page string) { s.set(func() { s.breakAt = page }) }

// Writes returns every attempt to change the store. None succeeds.
func (s *Store) Writes() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.writes)
}

func (s *Store) set(change func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	change()
}

type object = map[string]any

func (s *Store) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var body struct {
		Operation string `json:"operationName"`
		Query     string `json:"query"`
		Variables struct {
			Collection string `json:"collection"`
			Product    string `json:"product"`
			After      string `json:"after"`
		} `json:"variables"`
	}
	badBody := json.UnmarshalRead(http.MaxBytesReader(w, r.Body, 1<<20), &body) != nil
	// Anything that is not plainly a query is an attempted write.
	if r.Method != http.MethodGet && !strings.HasPrefix(strings.TrimSpace(body.Query), "query ") {
		s.writes = append(s.writes, r.Method+" "+r.URL.Path)
		http.Error(w, "this practice store is read-only", http.StatusForbidden)
		return
	}
	if s.revoked || r.Header.Get("X-Shopify-Access-Token") != Token {
		http.Error(w, "invalid token", http.StatusUnauthorized)
		return
	}
	if badBody || r.URL.Path != "/admin/api/2026-10/graphql.json" {
		http.NotFound(w, r)
		return
	}
	if s.throttled {
		s.throttled = false
		reply(w, object{
			"errors":     []object{{"message": "Throttled", "extensions": object{"code": "THROTTLED"}}},
			"extensions": object{"cost": object{"requestedQueryCost": 100, "throttleStatus": object{"currentlyAvailable": 99, "restoreRate": 100}}},
		})
		return
	}
	after, _ := strconv.Atoi(body.Variables.After)
	if s.breakAt == fmt.Sprintf("%s %d", body.Operation, after/pageSize+1) {
		panic(http.ErrAbortHandler)
	}
	switch body.Operation {
	case "Access":
		var scopes []object
		for _, scope := range s.scopes {
			scopes = append(scopes, object{"handle": scope})
		}
		var collection any
		if body.Variables.Collection == Collection {
			collection = object{"id": Collection, "title": "Summer Shop"}
		}
		reply(w, object{"data": object{"currentAppInstallation": object{"accessScopes": scopes}, "collection": collection}})
	case "Products":
		var nodes []object
		for i, p := range s.products {
			nodes = append(nodes, object{"id": productID(i), "title": p.title})
		}
		reply(w, object{"data": object{"collection": object{"products": paged(nodes, after)}}})
	case "Variants":
		for i, p := range s.products {
			if productID(i) == body.Variables.Product {
				reply(w, object{"data": object{"product": object{"variants": paged(p.nodes(i), after)}}})
				return
			}
		}
		reply(w, object{"data": object{"product": nil}})
	default:
		reply(w, object{"errors": []object{{"message": "unknown operation"}}})
	}
}

func productID(i int) string { return fmt.Sprintf("gid://shopify/Product/%d", 2001+i) }

func (p product) nodes(productIndex int) []object {
	var nodes []object
	for i, v := range p.variants {
		var levels []object
		for j, l := range v.levels {
			quantities := []object{}
			if l.available != nil {
				quantities = append(quantities, object{"name": "available", "quantity": *l.available})
			}
			levels = append(levels, object{
				"location":   object{"id": fmt.Sprintf("gid://shopify/Location/%d", 4001+j), "name": l.location},
				"quantities": quantities,
			})
		}
		nodes = append(nodes, object{
			"id": fmt.Sprintf("gid://shopify/ProductVariant/%d", 3001+10*productIndex+i), "title": v.title, "inventoryPolicy": v.policy,
			"inventoryItem": object{"tracked": v.tracked, "inventoryLevels": object{"nodes": levels, "pageInfo": object{"hasNextPage": false}}},
		})
	}
	return nodes
}

func paged(nodes []object, after int) object {
	start := min(max(after, 0), len(nodes))
	end := min(start+pageSize, len(nodes))
	return object{
		"nodes":    nodes[start:end],
		"pageInfo": object{"hasNextPage": end < len(nodes), "endCursor": strconv.Itoa(end)},
	}
}

func reply(w http.ResponseWriter, body object) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.MarshalWrite(w, body)
}
