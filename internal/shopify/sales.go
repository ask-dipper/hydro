package shopify

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"
	_ "time/tzdata" // A container may have no time zones of its own.

	"github.com/ask-dipper/dipper/internal/stock"
)

const ordersScope = "read_orders"

type lineItems struct {
	Nodes []struct {
		Quantity        int `json:"quantity"`
		CurrentQuantity int `json:"currentQuantity"`
		// Variant is missing if it has since been deleted.
		Variant *stock.Item `json:"variant"`
	} `json:"nodes"`
	PageInfo page `json:"pageInfo"`
}

type order struct {
	ID          string     `json:"id"`
	ProcessedAt time.Time  `json:"processedAt"`
	CancelledAt *time.Time `json:"cancelledAt"`
	Test        bool       `json:"test"`
	LineItems   lineItems  `json:"lineItems"`
}

// Sales reads the collection's stock and what it sold over whole days in the
// shop's time zone, up to yesterday. Any failure discards the whole read.
func (s *Store) Sales(ctx context.Context, days int) (stock.Sales, error) {
	started := time.Now().UTC()
	connection, err := s.Connection(ctx)
	if err != nil {
		return stock.Sales{}, err
	}
	if !slices.Contains(connection.Access, ordersScope) {
		return stock.Sales{}, fmt.Errorf("to read sales, the token needs %s", ordersScope)
	}
	sales, err := s.sales(ctx, started, days)
	if err != nil {
		return stock.Sales{}, fmt.Errorf("the read stopped before it was complete, so nothing from it can be used: %w", err)
	}
	sales.Source, sales.Collection = s.source, connection.Collection
	sales.Started, sales.Finished, sales.Complete = started, time.Now().UTC(), true
	return sales, nil
}

func (s *Store) sales(ctx context.Context, now time.Time, days int) (stock.Sales, error) {
	var data struct {
		Shop struct {
			CurrencyCode string `json:"currencyCode"`
			IanaTimezone string `json:"ianaTimezone"`
		} `json:"shop"`
	}
	if err := s.query(ctx, "Shop", shopQuery, nil, &data); err != nil {
		return stock.Sales{}, err
	}
	zone, err := time.LoadLocation(data.Shop.IanaTimezone)
	if err != nil || data.Shop.IanaTimezone == "" || data.Shop.CurrencyCode == "" {
		return stock.Sales{}, errors.New("the store did not give a usable time zone and currency")
	}
	until := stock.DayOf(now, zone)
	sales := stock.Sales{Currency: data.Shop.CurrencyCode, Zone: data.Shop.IanaTimezone, From: until.Add(-days), Until: until, Sales: []stock.Sale{}}

	if sales.Products, err = s.products(ctx); err != nil {
		return stock.Sales{}, err
	}
	wanted := map[string]bool{}
	for i := range sales.Products {
		if err := s.variants(ctx, "Items", itemsQuery, &sales.Products[i]); err != nil {
			return stock.Sales{}, err
		}
		for _, v := range sales.Products[i].Variants {
			wanted[v.ID] = true
		}
	}

	filter := fmt.Sprintf("processed_at:>='%s' processed_at:<'%s'", sales.From.In(zone).Format(time.RFC3339), sales.Until.In(zone).Format(time.RFC3339))
	err = s.orders(ctx, filter, func(o order) error {
		// Check the dates too, because a store can ignore a filter it can't read.
		day := stock.DayOf(o.ProcessedAt, zone)
		if o.Test || o.CancelledAt != nil || day.Before(sales.From) || !day.Before(sales.Until) {
			return nil
		}
		sales.Orders++
		return s.lines(ctx, o, func(variant string, quantity, current int) {
			if wanted[variant] && quantity > 0 {
				sales.Sales = append(sales.Sales, stock.Sale{Variant: variant, Day: day, Sold: quantity, Returned: quantity - current})
			}
		})
	})
	return sales, err
}

func (s *Store) orders(ctx context.Context, filter string, each func(order) error) error {
	seen := map[string]bool{}
	for after := ""; ; {
		var data struct {
			Orders *struct {
				Nodes    []order `json:"nodes"`
				PageInfo page    `json:"pageInfo"`
			} `json:"orders"`
		}
		if err := s.query(ctx, "Orders", ordersQuery, variables("filter", filter, after), &data); err != nil {
			return err
		}
		if data.Orders == nil {
			return errors.New("the store did not list its orders")
		}
		for _, o := range data.Orders.Nodes {
			// As with products, a repeat means another may have been skipped.
			if seen[o.ID] {
				return errors.New("the orders changed during the read; try again")
			}
			seen[o.ID] = true
			if err := each(o); err != nil {
				return err
			}
		}
		next := data.Orders.PageInfo
		if !next.HasNextPage {
			return nil
		}
		if next.EndCursor == "" || next.EndCursor == after {
			return errors.New("the store did not say where the next page starts")
		}
		after = next.EndCursor
	}
}

// lines gives every line of an order, asking for more pages if it is a long one.
func (s *Store) lines(ctx context.Context, o order, each func(variant string, quantity, current int)) error {
	for items := o.LineItems; ; {
		for _, line := range items.Nodes {
			if line.Variant != nil {
				each(line.Variant.ID, line.Quantity, line.CurrentQuantity)
			}
		}
		if !items.PageInfo.HasNextPage {
			return nil
		}
		after := items.PageInfo.EndCursor
		var data struct {
			Order *struct {
				LineItems lineItems `json:"lineItems"`
			} `json:"order"`
		}
		if err := s.query(ctx, "Lines", linesQuery, variables("order", o.ID, after), &data); err != nil {
			return err
		}
		if data.Order == nil || after == "" || data.Order.LineItems.PageInfo.HasNextPage && data.Order.LineItems.PageInfo.EndCursor == after {
			return errors.New("the store did not give the rest of a long order")
		}
		items = data.Order.LineItems
	}
}
