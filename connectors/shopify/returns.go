package shopify

import "context"

// Load every page under the original parent. A page from a different parent
// or a repeated cursor makes the entire answer unusable.
func collect[T any](ctx context.Context, a admin, id string, first page[T], document string) ([]T, error) {
	var items []T
	current := first
	seen := map[string]bool{}
	for {
		cursor, err := current.next()
		if err != nil || seen[cursor] {
			return nil, errSales
		}
		items = append(items, current.Nodes...)
		if cursor == "" {
			return items, nil
		}
		seen[cursor] = true
		var data struct {
			Parent struct {
				ID    string
				Items page[T]
			}
		}
		if err := a.fetch(ctx, document, map[string]string{"id": id, "after": cursor}, &data); err != nil {
			return nil, err
		}
		if data.Parent.ID != id {
			return nil, errSales
		}
		current = data.Parent.Items
	}
}

const moreShipmentLines = `query DipperShipment($id:ID!, $after:String!){
 parent:fulfillment(id:$id){ id items:fulfillmentLineItems(first:100, after:$after){ ` + shipmentLines + ` } }
}`

const moreOrderReturns = `query DipperOrderReturns($id:ID!, $after:String!){
 parent:order(id:$id){ id items:returns(first:100, after:$after){ ` + returnFields + ` } }
}`

const (
	reverseLineFields = `nodes { id fulfillmentLineItem { id } dispositions { id quantity type } } ` + pageFields
	reverseOrders     = `query DipperReverseOrders($id:ID!, $after:String){
 parent:return(id:$id){ id items:reverseFulfillmentOrders(first:5, after:$after){
 nodes { id lineItems(first:20){ ` + reverseLineFields + ` } } ` + pageFields + `
 } }
}`
)

const moreReverseLines = `query DipperReverseLines($id:ID!, $after:String!){
 parent:reverseFulfillmentOrder(id:$id){ id items:lineItems(first:100, after:$after){ ` + reverseLineFields + ` } }
}`

type (
	returnRef    struct{ ID, Status string }
	reverseOrder struct {
		ID        string
		LineItems page[reverseLine]
	}
	reverseLine struct {
		ID                  string
		FulfillmentLineItem struct{ ID string }
		Dispositions        []struct {
			ID, Type string
			Quantity *int32
		}
	}
)

// Match dispositions to shipped units first, then reconcile refunds against
// the same order lines. A request to return is not evidence of receipt.
func (a admin) subtractReturns(ctx context.Context, o order, lines map[string]*shippedUnits) error {
	returns, err := collect(ctx, a, o.ID, o.Returns, moreOrderReturns)
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	unique := func(id string) bool {
		if id == "" || seen[id] {
			return false
		}
		seen[id] = true
		return true
	}
	received := map[receipt]int64{}
	for _, r := range returns {
		if !unique(r.ID) {
			return errSales
		}
		switch r.Status {
		case "REQUESTED", "DECLINED", "CANCELED":
			continue
		case "OPEN", "CLOSED":
		default:
			return errSales
		}
		var data struct {
			Parent struct {
				ID    string
				Items page[reverseOrder]
			}
		}
		if err := a.fetch(ctx, reverseOrders, map[string]string{"id": r.ID}, &data); err != nil {
			return err
		}
		if data.Parent.ID != r.ID {
			return errSales
		}
		shipments, err := collect(ctx, a, r.ID, data.Parent.Items, reverseOrders)
		if err != nil {
			return err
		}
		for _, shipment := range shipments {
			if !unique(shipment.ID) {
				return errSales
			}
			items, err := collect(ctx, a, shipment.ID, shipment.LineItems, moreReverseLines)
			if err != nil {
				return err
			}
			for _, item := range items {
				if !unique(item.ID) || item.Dispositions == nil {
					return errSales
				}
				for _, d := range item.Dispositions {
					if !unique(d.ID) || d.Quantity == nil || *d.Quantity < 0 {
						return errSales
					}
					switch d.Type {
					case "MISSING", "PROCESSING_REQUIRED":
						continue
					case "RESTOCKED", "NOT_RESTOCKED":
					default:
						return errSales
					}
					units := lines[item.FulfillmentLineItem.ID]
					if units == nil || *d.Quantity > units.fulfilled-units.returned {
						return errSales
					}
					units.returned += *d.Quantity
					received[receipt{r.ID, units.line}] += int64(*d.Quantity)
				}
			}
		}
	}
	return a.checkRefunds(ctx, o, lines, received)
}
