package shopify

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"time"

	graphql "github.com/graph-gophers/graphql-go"

	"github.com/ask-dipper/dipper/internal/query"
)

// Dipper exposes the same small schema for both stores. Only the connector's
// own read-only Admin API documents are ever sent to Shopify.
const (
	basicSchema = `type Query {shop: Shop!, variants: [Variant!]!}` + sharedTypes
	salesSchema = `type Query {
 shop: Shop!
 variants: [Variant!]!
 sales(from: String!, to: String!): [Sale!]!
}
type Sale { date: String!, variantId: String!, fulfilled: Int!, returned: Int! }
` + sharedTypes
)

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

type selection struct {
	Shop       shop
	variants   func() ([]variant, error)
	sales      func() ([]sale, error)
	request    query.Request
	usedPeriod atomic.Bool
	manual     *manualPeriod // only for offline validation of an unbound saved query
}

// Variants reads current levels, independently of the sales period.
func (s *selection) Variants() ([]variant, error) { return s.variants() }

// Sales only accepts the effective dates declared by the caller.
func (s *selection) Sales(args struct{ From, To string }) ([]sale, error) {
	if s.manual != nil {
		s.usedPeriod.Store(true)
		s.manual.note(args.From, args.To)
		return nil, nil
	}
	if args.From == "" || args.From != s.request.From || args.To != s.request.To {
		return nil, errors.New("sales must use the requested --from and --to dates")
	}
	s.usedPeriod.Store(true)
	return s.sales()
}

// ValidateSavedQuery checks a document that a person can run with an
// explicit period, including one that uses fixed dates. A real read always
// requires the supplied dates to match exactly.
func (c *Config) ValidateSavedQuery(ctx context.Context, text string) error {
	// Discover a possible binding, then validate it through the same strict
	// code as a normal read. This also rejects conflicting literals across
	// selections and quoted strings that only look like variables.
	d := selection{manual: &manualPeriod{from: "0000-01-01", to: "9999-12-31"}, variants: func() ([]variant, error) { return nil, nil }}
	r := query.Request{Text: text}
	if _, err := d.execute(ctx, r, c.salesEnabled()); err != nil {
		return err
	}
	if d.usedPeriod.Load() {
		r.From, r.To = d.manual.from, d.manual.to
	}
	return c.ValidateQuery(ctx, r)
}

// An unbound variable can take any date. Each literal constrains a bound.
// Resolvers can run in parallel. Nothing here contacts a store.
type manualPeriod struct {
	mu       sync.Mutex
	from, to string
}

func (m *manualPeriod) note(from, to string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if from != "$from" {
		m.from = from
	}
	if to != "$to" {
		m.to = to
	}
}

// ValidateQuery uses empty local resolvers to catch missing variables,
// writes and ambiguous operations before accessing a source.
func (c *Config) ValidateQuery(ctx context.Context, r query.Request) error {
	return validateDocument(ctx, r, c.salesEnabled())
}

func validateDocument(ctx context.Context, r query.Request, sales bool) error {
	d := selection{variants: func() ([]variant, error) { return nil, nil }, sales: func() ([]sale, error) { return nil, nil }}
	_, err := d.execute(ctx, r, sales)
	return err
}

func (s *selection) execute(ctx context.Context, r query.Request, sales bool) (query.Result, error) {
	if err := r.Validate(); err != nil {
		return query.Result{}, err
	}
	s.request = r
	document := basicSchema
	if sales {
		document = salesSchema
	} else if r.From != "" {
		return query.Result{}, errors.New("live sales periods need a connection with orders access")
	}
	schema, err := graphql.ParseSchema(document, s, graphql.UseFieldResolvers(), graphql.MaxDepth(8), graphql.MaxQueryLength(65536), graphql.MaxSelections(500))
	if err != nil {
		return query.Result{}, err
	}
	vars := map[string]any{}
	if s.manual != nil {
		vars["from"], vars["to"] = "$from", "$to"
	} else if r.From != "" {
		vars["from"], vars["to"] = r.From, r.To
	}
	response := schema.Exec(ctx, r.Text, "", vars)
	// GraphQL allows partial success. Dipper never publishes partial answers.
	if len(response.Errors) > 0 {
		return query.Result{}, fmt.Errorf("read-only GraphQL query failed: %s", response.Errors[0].Message)
	}
	if r.From != "" && !s.usedPeriod.Load() {
		return query.Result{}, errors.New("this query did not use the requested sales period; omit --from and --to")
	}
	return query.Result{TimeZone: s.Shop.IanaTimezone, Data: response.Data}, nil
}

type demo struct {
	Shop     shop
	Variants []variant
	page     func(int) ([]sale, error)
}

// PeriodField allows historical refreshes only for sales. Inventory in
// the same answer is a current reading, regardless of the dates requested.
func (c *Config) PeriodField(collection string) string {
	if c.Simulation && collection == "sales" {
		return "date"
	}
	return ""
}

// Today freezes the simulated calendar so the example works on any date.
func (c *Config) Today() (time.Time, error) {
	if !c.Simulation {
		return time.Time{}, errors.New("live calendars need a verified session")
	}
	zone, err := time.LoadLocation(storeData(c.Store).Shop.IanaTimezone)
	if err != nil {
		return time.Time{}, err
	}
	return time.Date(2026, 5, 31, 12, 0, 0, 0, zone), nil
}

// Read executes a single GraphQL operation against the simulated store.
func (c *Config) Read(ctx context.Context, r query.Request) (query.Result, error) {
	if !c.Simulation {
		return query.Result{}, errors.New("live queries need a verified session")
	}
	if err := c.Validate(); err != nil {
		return query.Result{}, err
	}
	return storeData(c.Store).execute(ctx, r)
}

func (d *demo) execute(ctx context.Context, r query.Request) (query.Result, error) {
	s := selection{Shop: d.Shop, variants: func() ([]variant, error) { return d.Variants, nil }, sales: func() ([]sale, error) { return d.sales(ctx, r) }}
	return s.execute(ctx, r, true)
}

func (d *demo) sales(ctx context.Context, r query.Request) ([]sale, error) {
	if r.From < "2026-05-01" || r.To > "2026-06-01" {
		return nil, errors.New("demo sales cover May 2026 only; try --from 2026-05-01 --to 2026-05-08")
	}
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
			if row.Date >= r.From && row.Date < r.To {
				rows = append(rows, row)
			}
		}
	}
}

func storeData(domain string) *demo {
	d := &demo{Shop: shop{"Example Shop", domain, "America/Denver"}, Variants: []variant{
		{"v1", "Blue mug, 12 oz", true, []level{{"north", 2}, {"south", 4}}},
		{"v2", "Tea towel", true, []level{{"north", 12}, {"south", 0}}},
		{"v3", "Gift card", false, nil},
		{"v5", "Sample bowl", true, nil},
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
