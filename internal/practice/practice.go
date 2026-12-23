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
	"time"
)

// Invented values that a connection to a fresh store needs.
const (
	Token      = "practice-token"
	Login      = "practice-app:practice-secret" // Of an app, instead of a token.
	Collection = "gid://shopify/Collection/1001"
)

// pageSize is small so that ordinary reads need several pages.
const pageSize = 2

type level struct {
	location            string
	available, incoming *int
}

type variant struct {
	title, policy string
	sku           string
	cost          *float64
	tracked       bool
	levels        []level
}

type product struct {
	title    string
	variants []variant
	removed  bool
	created  time.Time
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
	removal   Removal
	removals  []string
	source    object
	plan      string
	title     string // Of the collection.
	orders    []Order
	logins    int // How many tokens its app's login has been given.
}

// Removal is how the store treats requests to remove a product.
type Removal int

// Work normally, or fail in one of these ways.
const (
	Works        Removal = iota
	LosesReply           // Removes the product, then drops the connection.
	LosesRequest         // Drops the connection and does nothing.
	Refuses              // Says no.
	Stalls               // Accepts the request but never acts on it.
)

// New returns a store with the same four products every time.
func New() *Store {
	n := func(i int) *int { return &i }
	const main, second = "Main Warehouse", "Harbour Shop"
	v := func(title, policy string, atMain, atSecond *int) variant {
		return variant{title: title, policy: policy, tracked: true, levels: []level{{location: main, available: atMain}, {location: second, available: atSecond}}}
	}
	return &Store{
		scopes: []string{"read_products", "read_inventory", "read_locations"},
		plan:   "Development",
		title:  "Summer Shop",
		source: object{"__typename": "CollectionConditionsSource", "id": sourceID, "shareable": false, "targetType": "PRODUCTS", "inclusion": object{"conditions": []object{}}},
		products: []product{
			{title: "Coral Tee", variants: []variant{v("Small", "DENY", n(0), n(0)), v("Medium", "DENY", n(0), n(-1)), v("Large", "DENY", n(0), n(0))}},
			{title: "Drift Hoodie", variants: []variant{v("One size", "CONTINUE", n(0), n(0))}},
			{title: "Kelp Cap", variants: []variant{v("One size", "DENY", n(0), nil)}},
			{title: "Tide Shorts", variants: []variant{v("Small", "DENY", n(0), n(0)), v("Medium", "DENY", n(0), n(3))}},
		},
	}
}

// Revoke makes the store refuse its token from now on.
func (s *Store) Revoke() { s.set(func() { s.revoked = true }) }

// Logins returns how many tokens the app's login has been given.
func (s *Store) Logins() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.logins
}

// ExpireToken ends the token that works now. Its app's login can get another.
func (s *Store) ExpireToken() { s.set(func() { s.logins++ }) }

func (s *Store) token() string {
	if s.logins == 0 {
		return Token
	}
	return fmt.Sprintf("%s-%d", Token, s.logins)
}

// Grant replaces the token's permissions.
func (s *Store) Grant(scopes ...string) { s.set(func() { s.scopes = scopes }) }

// AllowWrites gives the token permission to change products.
func (s *Store) AllowWrites() { s.set(func() { s.scopes = append(s.scopes, "write_products") }) }

// OnRemoval sets how the store treats requests to remove a product.
func (s *Store) OnRemoval(r Removal) { s.set(func() { s.removal = r }) }

// Restock sets how many of the first product the first location has.
func (s *Store) Restock(available int) {
	s.set(func() { *s.products[0].variants[0].levels[0].available = available })
}

// SellOut sells the last of the fourth product.
func (s *Store) SellOut() { s.set(func() { *s.products[3].variants[1].levels[1].available = 0 }) }

// ShareSource makes the collection's list of products one that others also use.
func (s *Store) ShareSource() { s.set(func() { s.source["shareable"] = true }) }

// Launch turns the store into one with a paid plan and real customers.
func (s *Store) Launch() { s.set(func() { s.plan = "Basic" }) }

// Removals returns each product the store was asked to remove, in order.
func (s *Store) Removals() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.removals)
}

// Throttle refuses the next request as too busy.
func (s *Store) Throttle() { s.set(func() { s.throttled = true }) }

// BreakAt drops the connection whenever a request asks for this page of
// "Products" or "Variants", for example "Products 2".
func (s *Store) BreakAt(page string) { s.set(func() { s.breakAt = page }) }

// Writes returns every attempt to change the store other than an allowed removal.
// None succeeds.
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
	if r.URL.Path == "/admin/oauth/access_token" {
		if s.revoked || r.PostFormValue("client_id")+":"+r.PostFormValue("client_secret") != Login {
			http.Error(w, "Oauth error invalid_client", http.StatusBadRequest)
			return
		}
		s.logins++
		reply(w, object{"access_token": s.token(), "expires_in": 86399})
		return
	}
	var body struct {
		Operation string `json:"operationName"`
		Query     string `json:"query"`
		Variables struct {
			Collection string `json:"collection"`
			Product    string `json:"product"`
			After      string `json:"after"`
			Filter     string `json:"filter"`
			Order      string `json:"order"`
			Source     string `json:"source"`
		} `json:"variables"`
	}
	badBody := json.UnmarshalRead(http.MaxBytesReader(w, r.Body, 1<<20), &body) != nil
	if body.Operation == "Remove" && body.Query == removeMutation && slices.Contains(s.scopes, "write_products") &&
		!s.revoked && r.Header.Get("X-Shopify-Access-Token") == s.token() &&
		body.Variables.Collection == Collection && body.Variables.Source == sourceID {
		s.remove(w, body.Variables.Product)
		return
	}
	// Anything else that is not plainly a query is an attempted write.
	if r.Method != http.MethodGet && !strings.HasPrefix(strings.TrimSpace(body.Query), "query ") {
		s.writes = append(s.writes, r.Method+" "+r.URL.Path)
		http.Error(w, "this practice store is read-only", http.StatusForbidden)
		return
	}
	if s.revoked || r.Header.Get("X-Shopify-Access-Token") != s.token() {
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
			collection = object{"id": Collection, "title": s.title}
		}
		reply(w, object{"data": object{"shop": object{"plan": object{"partnerDevelopment": false, "publicDisplayName": s.plan}}, "currentAppInstallation": object{"accessScopes": scopes}, "collection": collection}})
	case "Products":
		var nodes []object
		for i, p := range s.products {
			if p.removed {
				continue
			}
			nodes = append(nodes, object{"id": productID(i), "title": p.title})
		}
		reply(w, object{"data": object{"collection": object{"products": paged(nodes, after)}}})
	case "Variants", "Items":
		for i, p := range s.products {
			if productID(i) == body.Variables.Product {
				got := object{"variants": paged(p.nodes(i, body.Operation == "Items"), after)}
				if body.Operation == "Items" {
					got["createdAt"] = p.created.Format(time.RFC3339)
				}
				reply(w, object{"data": object{"product": got}})
				return
			}
		}
		reply(w, object{"data": object{"product": nil}})
	case "Shop":
		reply(w, object{"data": object{"shop": object{"currencyCode": "USD", "ianaTimezone": Zone}}})
	case "Orders", "Lines":
		if !slices.Contains(s.scopes, "read_orders") {
			reply(w, object{"errors": []object{{"message": "Access denied", "extensions": object{"code": "ACCESS_DENIED"}}}})
			return
		}
		if body.Operation == "Orders" {
			s.listOrders(w, body.Variables.Filter, after)
		} else {
			s.listLines(w, body.Variables.Order, after)
		}
	case "Sources":
		reply(w, object{"data": object{"collection": object{"sources": []object{s.source}}}})
	case "Member":
		present := false
		for i, p := range s.products {
			present = present || productID(i) == body.Variables.Product && !p.removed
		}
		reply(w, object{"data": object{"collection": object{"hasProduct": present}}})
	default:
		reply(w, object{"errors": []object{{"message": "unknown operation"}}})
	}
}

const (
	sourceID = "gid://shopify/CollectionConditionsSource/5001"
	// removeMutation is the one change this store understands, word for word.
	removeMutation = `mutation Remove($collection: ID!, $source: ID!, $product: ID!) {
  collectionUpdate(collection: {id: $collection, sourcesToUpdate: [{condition: {id: $source, inclusion: {selectionsToRemove: [{productId: $product}]}}}]}) {
    job { id }
    userErrors { message }
  }
}`
)

func (s *Store) remove(w http.ResponseWriter, id string) {
	s.removals = append(s.removals, id)
	problems := []object{}
	switch s.removal {
	case LosesRequest:
		panic(http.ErrAbortHandler)
	case Refuses:
		problems = append(problems, object{"message": "invented refusal"})
	case Works, LosesReply:
		for i := range s.products {
			if productID(i) == id {
				s.products[i].removed = true
			}
		}
	case Stalls:
	}
	if s.removal == LosesReply {
		panic(http.ErrAbortHandler)
	}
	reply(w, object{"data": object{"collectionUpdate": object{"job": object{"id": "gid://shopify/Job/6001"}, "userErrors": problems}}})
}

func variantID(product, i int) string {
	return fmt.Sprintf("gid://shopify/ProductVariant/%d", 3001+10*product+i)
}

func productID(i int) string { return fmt.Sprintf("gid://shopify/Product/%d", 2001+i) }

func (p product) nodes(productIndex int, detailed bool) []object {
	var nodes []object
	for i, v := range p.variants {
		var levels []object
		for j, l := range v.levels {
			quantities := []object{}
			if l.available != nil {
				quantities = append(quantities, object{"name": "available", "quantity": *l.available})
			}
			if detailed && l.incoming != nil {
				quantities = append(quantities, object{"name": "incoming", "quantity": *l.incoming})
			}
			levels = append(levels, object{
				"location":   object{"id": fmt.Sprintf("gid://shopify/Location/%d", 4001+j), "name": l.location},
				"quantities": quantities,
			})
		}
		node := object{
			"id": variantID(productIndex, i), "title": v.title, "inventoryPolicy": v.policy,
			"inventoryItem": object{"tracked": v.tracked, "inventoryLevels": object{"nodes": levels, "pageInfo": object{"hasNextPage": false}}},
		}
		if detailed {
			node["sku"] = v.sku
			if v.cost != nil {
				node["inventoryItem"].(object)["unitCost"] = object{"amount": strconv.FormatFloat(*v.cost, 'f', -1, 64)}
			}
		}
		nodes = append(nodes, node)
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
