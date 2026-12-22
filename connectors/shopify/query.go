package shopify

import (
	"context"
	"errors"
	"fmt"
	"sync/atomic"

	graphql "github.com/graph-gophers/graphql-go"

	"github.com/ask-dipper/dipper/internal/query"
)

// This is the demo service's schema, not the Shopify Admin API. There is no
// mutation or subscription root. The executor only sees the public fixture.
const demoSchema = `
type Query {
 shop: Shop!
 variants: [Variant!]!
 sales(from: String!, to: String!): [Sale!]!
}
type Sale { date: String!, variantId: String!, fulfilled: Int!, returned: Int! }
` + sharedTypes

const sharedTypes = `
type Shop { name: String!, myshopifyDomain: String!, ianaTimezone: String! }
type Variant { id: String!, title: String!, tracked: Boolean!, inventory: [Level!]! }
type Level { locationId: String!, available: Int! }
`

type (
	shop    struct{ Name, MyshopifyDomain, IanaTimezone string }
	variant struct {
		ID, Title string
		Tracked   bool
		Inventory []level
	}
)

type (
	level struct {
		LocationID string
		Available  int32
	}
	sale struct {
		Date, VariantID     string
		Fulfilled, Returned int32
	}
)

type demo struct {
	Shop       shop
	Variants   []variant
	request    query.Request
	page       func(int) ([]sale, error)
	usedPeriod atomic.Bool
}

// Sales reports quantities for the order date in the store's calendar. Pages
// are ordered, disjoint and end with an empty page.
func (d *demo) Sales(ctx context.Context, args struct{ From, To string }) ([]sale, error) {
	if args.From == "" || args.From != d.request.From || args.To != d.request.To {
		return nil, errors.New("sales must use the requested --from and --to dates")
	}
	if args.From < "2026-05-01" || args.To > "2026-06-01" {
		return nil, errors.New("demo sales cover May 2026 only; try --from 2026-05-01 --to 2026-05-08")
	}
	d.usedPeriod.Store(true)
	var rows []sale
	for index := 0; ; index++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		page, err := d.page(index)
		if err != nil {
			return nil, fmt.Errorf("sales page %d failed; no results returned", index+1)
		}
		if len(page) == 0 {
			return rows, nil
		}
		for _, row := range page {
			if row.Date >= args.From && row.Date < args.To {
				rows = append(rows, row)
			}
		}
	}
}

// Read executes a single GraphQL operation against the simulated store.
func (c *Config) Read(ctx context.Context, r query.Request) (query.Result, error) {
	if !c.Simulation {
		return query.Result{}, errors.New("live queries need a verified session")
	}
	if err := c.Validate(); err != nil {
		return query.Result{}, err
	}
	if err := r.Validate(); err != nil {
		return query.Result{}, err
	}
	d := storeData(c.Store)
	return d.execute(ctx, r)
}

func (d *demo) execute(ctx context.Context, r query.Request) (query.Result, error) {
	d.request = r
	schema, err := graphql.ParseSchema(demoSchema, d, graphql.UseFieldResolvers(), graphql.MaxDepth(8), graphql.MaxQueryLength(65536), graphql.MaxSelections(500))
	if err != nil {
		return query.Result{}, err
	}
	vars := map[string]any{}
	if r.From != "" {
		vars["from"], vars["to"] = r.From, r.To
	}
	response := schema.Exec(ctx, r.Text, "", vars)
	// GraphQL allows partial success. Dipper never publishes partial answers.
	if len(response.Errors) != 0 {
		return query.Result{}, fmt.Errorf("read-only GraphQL query failed: %s", response.Errors[0].Message)
	}
	if r.From != "" && !d.usedPeriod.Load() {
		return query.Result{}, errors.New("this query did not use the requested sales period; omit --from and --to")
	}
	return query.Result{TimeZone: d.Shop.IanaTimezone, Data: response.Data}, nil
}

func storeData(domain string) *demo {
	d := &demo{Shop: shop{"Example Shop", domain, "America/Denver"}, Variants: []variant{
		{"v1", "Blue mug, 12 oz", true, []level{{"north", 2}, {"south", 4}}},
		{"v2", "Tea towel", true, []level{{"north", 12}, {"south", 0}}},
		{"v3", "Gift card", false, nil},
	}}
	pages := [][]sale{
		{{"2026-05-01", "v1", 20, 1}, {"2026-05-03", "v2", 5, 0}},
		{{"2026-05-07", "v1", 14, 3}, {"2026-05-08", "v2", 2, 0}},
	}
	if domain == "outlet.myshopify.com" {
		d.Shop.Name = "Example Outlet"
		d.Variants = []variant{{"v4", "Green mug", true, []level{{"outlet", 9}}}}
		pages = [][]sale{{{"2026-05-04", "v4", 7, 1}}}
	}
	d.page = func(i int) ([]sale, error) {
		if i >= len(pages) {
			return nil, nil
		}
		return pages[i], nil
	}
	return d
}
