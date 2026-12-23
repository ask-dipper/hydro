package practice

import (
	_ "embed"
	"encoding/json/v2"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"time"
	_ "time/tzdata" // A container may have no time zones of its own.
)

// Zone is far from UTC, so that a mistake about where days begin shows up.
const Zone = "America/Denver"

// The same products are used by scripts/test-store in a real development store.
//
//go:embed catalogue.json
var catalogue []byte

type catalogued struct {
	Collection string `json:"collection"`
	Products   []struct {
		SKU      string   `json:"sku"`
		Title    string   `json:"title"`
		Cost     *float64 `json:"cost"`
		Stock    int      `json:"stock"`
		Incoming int      `json:"incoming"`
		// Created is how many days ago. Zero means long ago.
		Created int `json:"created"`
		// Sales are periods: from and to in days ago, then units a week.
		Sales [][3]float64 `json:"sales"`
		// Bulk orders are days ago, then units.
		Bulk [][2]int `json:"bulk"`
		// Returned is the share that came back.
		Returned float64 `json:"returned"`
	} `json:"products"`
}

// Order is one invented past order.
type Order struct {
	ID        string    `json:"id"`
	At        time.Time `json:"at"`
	Lines     []Line    `json:"lines"`
	Test      bool      `json:"test,omitzero"`
	Cancelled bool      `json:"cancelled,omitzero"`
}

// Line is one product in an order.
type Line struct {
	SKU      string `json:"sku"`
	Quantity int    `json:"quantity"`
	Returned int    `json:"returned,omitzero"`
	variant  string
}

// maxLines is above pageSize, so that some orders need a second page.
const maxLines = 3

// NewRestock returns a store with 60 days of sales up to yesterday. Each product
// has something about it that makes reordering harder, listed in catalogue.json.
func NewRestock(now time.Time) *Store {
	var c catalogued
	if err := json.Unmarshal(catalogue, &c); err != nil {
		panic(err) // It is built into the program.
	}
	s := New()
	s.title = c.Collection
	s.scopes = append(s.scopes, "read_orders")
	s.products = nil
	for _, p := range c.Products {
		created := 400
		if p.Created > 0 {
			created = p.Created
		}
		s.products = append(s.products, product{
			title: p.Title, created: now.AddDate(0, 0, -created),
			variants: []variant{{
				title: "Default Title", policy: "DENY", sku: p.SKU, cost: p.Cost, tracked: true,
				levels: []level{{"Shop location", new(p.Stock), new(p.Incoming)}},
			}},
		})
	}
	s.orders = c.orders(now)
	return s
}

// orders spreads each product's sales evenly over its periods.
func (c catalogued) orders(now time.Time) []Order {
	zone, err := time.LoadLocation(Zone)
	if err != nil {
		panic(err) // The time zones are built into the program.
	}
	var all []Order
	add := func(daysAgo int, lines []Line) {
		y, m, d := now.In(zone).Date()
		all = append(all, Order{
			ID: fmt.Sprintf("gid://shopify/Order/%d", 7001+len(all)),
			At: time.Date(y, m, d-daysAgo, 12, len(all)%60, 0, 0, zone).UTC(), Lines: lines,
		})
	}
	returns := make([]float64, len(c.Products))
	for daysAgo := 60; daysAgo > 0; daysAgo-- {
		var today []Line
		for i, p := range c.Products {
			for _, period := range p.Sales {
				from, to, weekly := int(period[0]), int(period[1]), period[2]
				if daysAgo > from || daysAgo < to {
					continue
				}
				before := float64(from - daysAgo)
				units := int((before+1)*weekly/7) - int(before*weekly/7)
				if units == 0 {
					continue
				}
				returns[i] += float64(units) * p.Returned
				back := int(returns[i])
				returns[i] -= float64(back)
				today = append(today, Line{p.SKU, units, back, variantID(i, 0)})
			}
			for _, bulk := range p.Bulk {
				if bulk[0] == daysAgo {
					add(daysAgo, []Line{{p.SKU, bulk[1], 0, variantID(i, 0)}})
				}
			}
		}
		for lines := range slices.Chunk(today, maxLines) {
			add(daysAgo, lines)
		}
	}
	return all
}

// Orders returns every order.
func (s *Store) Orders() []Order {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.orders)
}

// AddOrder records another order for a SKU. Change it with the options below.
func (s *Store) AddOrder(at time.Time, sku string, quantity int, test, cancelled bool) {
	s.set(func() {
		line := Line{SKU: sku, Quantity: quantity}
		for i, p := range s.products {
			if p.variants[0].sku == sku {
				line.variant = variantID(i, 0)
			}
		}
		s.orders = append(s.orders, Order{fmt.Sprintf("gid://shopify/Order/%d", 7001+len(s.orders)), at, []Line{line}, test, cancelled})
	})
}

var orderFilter = regexp.MustCompile(`^processed_at:>='([^']+)' processed_at:<'([^']+)'$`)

func (s *Store) listOrders(w http.ResponseWriter, filter string, after int) {
	bounds := orderFilter.FindStringSubmatch(filter)
	if bounds == nil {
		reply(w, object{"errors": []object{{"message": "unknown filter"}}})
		return
	}
	from, err1 := time.Parse(time.RFC3339, bounds[1])
	until, err2 := time.Parse(time.RFC3339, bounds[2])
	if err1 != nil || err2 != nil {
		reply(w, object{"errors": []object{{"message": "bad date"}}})
		return
	}
	var nodes []object
	for _, o := range s.orders {
		if o.At.Before(from) || !o.At.Before(until) {
			continue
		}
		var cancelled any
		if o.Cancelled {
			cancelled = o.At.Format(time.RFC3339)
		}
		nodes = append(nodes, object{
			"id": o.ID, "processedAt": o.At.Format(time.RFC3339), "cancelledAt": cancelled, "test": o.Test,
			"lineItems": paged(o.nodes(), 0),
		})
	}
	reply(w, object{"data": object{"orders": paged(nodes, after)}})
}

func (s *Store) listLines(w http.ResponseWriter, id string, after int) {
	for _, o := range s.orders {
		if o.ID == id {
			reply(w, object{"data": object{"order": object{"lineItems": paged(o.nodes(), after)}}})
			return
		}
	}
	reply(w, object{"data": object{"order": nil}})
}

func (o Order) nodes() []object {
	var nodes []object
	for _, l := range o.Lines {
		var variant any // Deleted since.
		if l.variant != "" {
			variant = object{"id": l.variant}
		}
		nodes = append(nodes, object{"quantity": l.Quantity, "currentQuantity": l.Quantity - l.Returned, "variant": variant})
	}
	return nodes
}
