package shopify

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"
	_ "time/tzdata" // the store's calendar also works on hosts without zoneinfo

	"github.com/ask-dipper/dipper/internal/query"
)

// Read quantities, not prices, customer details or addresses. Work in small
// pages because the cost of nested connections multiplies on Shopify.
const countOrders = `query DipperCount($search: String!) {
 ordersCount(query:$search, limit:25000) { count precision }
}`

const (
	pageFields     = ` pageInfo { hasNextPage endCursor } `
	shipmentLines  = ` nodes { id quantity lineItem { id variant { id } } } ` + pageFields
	shipmentFields = `id status fulfillmentLineItems(first:4) {` + shipmentLines + `}`
	returnFields   = `nodes { id status } ` + pageFields
	ordersQuery    = `query DipperOrders($search: String!, $after: String) {
 orders(first: 20, after: $after, query: $search, sortKey: CREATED_AT) {
  nodes {
   id createdAt cancelledAt test
   fulfillmentsCount { count precision }
   fulfillments(first: 3) { ` + shipmentFields + ` }
   refunds(first: 10) { id }
   returns(first: 3) { ` + returnFields + ` }
  }` + pageFields + `
 }
}`
)

const splitShipments = `query DipperSplitOrder($id:ID!){
 order(id:$id) { id fulfillmentsCount { count precision } fulfillments(first:40) { ` + shipmentFields + ` } }
}`

var errSales = errors.New("incomplete or inconsistent Shopify sales data; no totals returned")

type exactCount struct {
	Count     *int
	Precision string
}

func (c exactCount) exact() bool { return c.Count != nil && *c.Count >= 0 && c.Precision == "EXACT" }

type order struct {
	ID                string
	CreatedAt         time.Time
	CancelledAt       json.RawMessage
	Test              *bool
	FulfillmentsCount exactCount
	Fulfillments      []shipment
	Returns           page[returnRef]
	Refunds           []refundRef
}

type shipment struct {
	ID, Status           string
	FulfillmentLineItems page[shipmentLine]
}
type shipmentLine struct {
	ID       string
	Quantity *int32
	LineItem struct {
		ID      string
		Variant json.RawMessage
	}
}

type period struct{ start, end time.Time }

// On transition days a local midnight can be absent or occur twice. Walk
// the zone intervals around the date to find its first actual instant.
func dayStart(date string, loc *time.Location) (time.Time, error) {
	midnight, err := time.Parse(time.DateOnly, date)
	if err != nil {
		return time.Time{}, err
	}
	for t := midnight.Add(-24 * time.Hour).In(loc); t.Before(midnight.Add(24 * time.Hour)); {
		_, offset := t.Zone()
		candidate := midnight.Add(-time.Duration(offset) * time.Second).In(loc)
		if candidate.Before(t) {
			candidate = t
		}
		_, end := t.ZoneBounds()
		if (end.IsZero() || candidate.Before(end)) && candidate.Format(time.DateOnly) == date {
			return candidate, nil
		}
		if end.IsZero() || !end.After(t) {
			break
		}
		t = end
	}
	return time.Time{}, errors.New("date is absent from the store calendar")
}

func salesPeriod(r query.Request, zone string, allOrders bool, now time.Time) (period, error) {
	loc, err := time.LoadLocation(zone)
	if err != nil || zone == "" || zone == "Local" {
		return period{}, errors.New("could not verify the store's time zone")
	}
	start, err1 := dayStart(r.From, loc)
	end, err2 := dayStart(r.To, loc)
	if err1 != nil || err2 != nil || !start.Before(end) || end.After(now) {
		return period{}, errors.New("use a range of complete calendar days in the store's time zone")
	}
	if !allOrders && start.Before(now.Add(-60*24*time.Hour)) {
		return period{}, errors.New("this token can only read the last 60 days; shorten the period or obtain read_all_orders")
	}
	return period{start, end}, nil
}

func (s *liveStore) orders(ctx context.Context, r query.Request) ([]sale, error) {
	dates, err := salesPeriod(r, s.Shop.IanaTimezone, s.allOrders, time.Now())
	if err != nil {
		return nil, err
	}
	return s.api.sales(ctx, dates)
}

func (a admin) sales(ctx context.Context, dates period) ([]sale, error) {
	search := fmt.Sprintf("created_at:>='%s' AND created_at:<'%s'", dates.start.UTC().Format(time.RFC3339), dates.end.UTC().Format(time.RFC3339))
	vars := map[string]string{"search": search}
	var count struct{ OrdersCount exactCount }
	if err := a.fetch(ctx, countOrders, vars, &count); err != nil {
		return nil, err
	}
	if !count.OrdersCount.exact() || *count.OrdersCount.Count >= 25000 {
		return nil, errors.New("cannot verify order coverage; query a shorter period")
	}
	seen := map[string]bool{}
	totals := map[salesKey]sale{}
	for len(seen) < *count.OrdersCount.Count {
		var data struct{ Orders page[order] }
		if err := a.fetch(ctx, ordersQuery, vars, &data); err != nil {
			return nil, err
		}
		next, err := data.Orders.next()
		if err != nil {
			return nil, errSales
		}
		for _, o := range data.Orders.Nodes {
			if o.ID == "" || seen[o.ID] || o.Test == nil || len(o.CancelledAt) == 0 || o.CreatedAt.Before(dates.start) || !o.CreatedAt.Before(dates.end) {
				return nil, errSales
			}
			seen[o.ID] = true
			if *o.Test || string(o.CancelledAt) != "null" {
				continue
			}
			date := o.CreatedAt.In(dates.start.Location()).Format(time.DateOnly)
			if err := a.addOrder(ctx, o, date, totals); err != nil {
				return nil, err
			}
		}
		if next == "" {
			break
		}
		if len(seen) >= *count.OrdersCount.Count {
			return nil, errSales
		}
		vars["after"] = next
	}
	if len(seen) != *count.OrdersCount.Count {
		return nil, errSales
	}
	rows := make([]sale, 0, len(totals))
	for _, row := range totals {
		rows = append(rows, row)
	}
	slices.SortFunc(rows, func(x, y sale) int {
		if x.Date != y.Date {
			return strings.Compare(x.Date, y.Date)
		}
		return strings.Compare(x.VariantID, y.VariantID)
	})
	return rows, nil
}

type salesKey struct{ date, variant string }

type shippedUnits struct {
	line, variant       string
	fulfilled, returned int32
}

func (a admin) addOrder(ctx context.Context, o order, date string, totals map[salesKey]sale) error {
	if !o.FulfillmentsCount.exact() || o.Fulfillments == nil {
		return errSales
	}
	count := *o.FulfillmentsCount.Count
	// Shopify returns a truncated array here rather than a paged connection.
	if count > len(o.Fulfillments) {
		if count > 40 {
			return errors.New("an order has more than 40 shipments; cannot verify all sales")
		}
		var more struct{ Order order }
		if err := a.fetch(ctx, splitShipments, map[string]string{"id": o.ID}, &more); err != nil {
			return err
		}
		if more.Order.ID != o.ID || !more.Order.FulfillmentsCount.exact() || *more.Order.FulfillmentsCount.Count != count {
			return errSales
		}
		o.Fulfillments = more.Order.Fulfillments
	}
	if count != len(o.Fulfillments) {
		return errSales
	}
	lines := map[string]*shippedUnits{}
	seen := map[string]bool{}
	for _, sh := range o.Fulfillments {
		if sh.ID == "" || seen[sh.ID] {
			return errSales
		}
		seen[sh.ID] = true
		switch sh.Status {
		case "CANCELLED", "ERROR", "FAILURE", "OPEN", "PENDING":
			continue
		case "SUCCESS":
		default:
			return errSales
		}
		shipped, err := collect(ctx, a, sh.ID, sh.FulfillmentLineItems, moreShipmentLines)
		if err != nil {
			return err
		}
		for _, line := range shipped {
			if line.ID == "" || line.LineItem.ID == "" || line.Quantity == nil || *line.Quantity < 0 || lines[line.ID] != nil {
				return errSales
			}
			var v struct{ ID string }
			// Custom and deleted items with a null variant cannot be reordered.
			if string(line.LineItem.Variant) != "null" && (json.Unmarshal(line.LineItem.Variant, &v) != nil || v.ID == "") {
				return errSales
			}
			lines[line.ID] = &shippedUnits{line: line.LineItem.ID, variant: v.ID, fulfilled: *line.Quantity}
		}
	}
	if err := a.subtractReturns(ctx, o, lines); err != nil {
		return err
	}
	for _, units := range lines {
		if units.variant == "" || units.fulfilled == 0 {
			continue
		}
		key := salesKey{date, units.variant}
		row := totals[key]
		if units.fulfilled > math.MaxInt32-row.Fulfilled {
			return errSales
		}
		row.Date, row.VariantID = date, units.variant
		row.Fulfilled += units.fulfilled
		row.Returned += units.returned
		totals[key] = row
	}
	return nil
}
