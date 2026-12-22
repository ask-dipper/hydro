package shopify

import (
	"context"
	"encoding/json"
	"errors"
)

// Order.refunds is an array without a cursor or a total. Expand orders
// that hit the inline limit, and never use a possibly truncated array.
const (
	moreRefunds  = `query DipperRefunds($id:ID!){order(id:$id) { id refunds(first:50) { id } }}`
	refundFields = `nodes { id quantity restockType lineItem { id } } ` + pageFields
	refundQuery  = `query DipperRefund($id:ID!){
 parent:node(id:$id) { ... on Refund { id return { id } items:refundLineItems(first:100){ ` + refundFields + ` } } }
}`
)

const moreRefundLines = `query DipperRefundLines($id:ID!, $after:String!){
 parent:node(id:$id) { ... on Refund { id items:refundLineItems(first:100, after:$after){ ` + refundFields + ` } } }
}`

type (
	refundRef  struct{ ID string }
	refundLine struct {
		ID, RestockType string
		Quantity        *int32
		LineItem        struct{ ID string }
	}
)

type receipt struct{ ref, line string }

func (a admin) checkRefunds(ctx context.Context, o order, lines map[string]*shippedUnits, received map[receipt]int64) error {
	refs := o.Refunds
	if len(refs) >= 10 {
		var data struct {
			Order struct {
				ID      string
				Refunds []refundRef
			}
		}
		if err := a.fetch(ctx, moreRefunds, map[string]string{"id": o.ID}, &data); err != nil {
			return err
		}
		if data.Order.ID != o.ID || len(data.Order.Refunds) < len(refs) || len(data.Order.Refunds) >= 50 {
			return errSales
		}
		for i, ref := range refs {
			if ref != data.Order.Refunds[i] {
				return errSales
			}
		}
		refs = data.Order.Refunds
	}
	if refs == nil {
		return errSales
	}
	seen := map[string]bool{}
	for _, ref := range refs {
		if ref.ID == "" || seen[ref.ID] {
			return errSales
		}
		seen[ref.ID] = true
		var data struct {
			Parent struct {
				ID     string
				Return json.RawMessage
				Items  page[refundLine]
			}
		}
		if err := a.fetch(ctx, refundQuery, map[string]string{"id": ref.ID}, &data); err != nil {
			return err
		}
		if data.Parent.ID != ref.ID {
			return errSales
		}
		var linked returnRef
		if string(data.Parent.Return) != "null" && (json.Unmarshal(data.Parent.Return, &linked) != nil || linked.ID == "") {
			return errSales
		}
		items, err := collect(ctx, a, ref.ID, data.Parent.Items, moreRefundLines)
		if err != nil {
			return err
		}
		for _, item := range items {
			if item.ID == "" || seen[item.ID] || item.LineItem.ID == "" || item.Quantity == nil || *item.Quantity < 0 {
				return errSales
			}
			seen[item.ID] = true
			switch item.RestockType {
			case "NO_RESTOCK", "CANCEL":
				continue
			case "RETURN":
			case "LEGACY_RESTOCK":
				return errors.New("a legacy restock cannot be distinguished from a cancellation; no totals returned")
			default:
				return errSales
			}
			if linked.ID != "" {
				// Linked refunds describe units already counted via dispositions.
				key := receipt{linked.ID, item.LineItem.ID}
				received[key] -= int64(*item.Quantity)
				if received[key] < 0 {
					return errSales
				}
				continue
			}
			// A standalone RETURN applies to an order line, possibly shipped in
			// parts. Allocate only to as-yet unreturned units on that line.
			remaining := *item.Quantity
			for _, units := range lines {
				if units.line == item.LineItem.ID {
					n := min(remaining, units.fulfilled-units.returned)
					units.returned += n
					remaining -= n
				}
			}
			if remaining != 0 {
				return errSales
			}
		}
	}
	return nil
}
