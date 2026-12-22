package shopify

import (
	"context"
	"errors"
)

const levelsFields = `{
 nodes { location { id isActive } quantities(names: ["available"]) { name quantity } }
 pageInfo { hasNextPage endCursor }
}`

const variantsQuery = `query DipperVariants($after: String) {
 productVariants(first: 20, after: $after) {
  nodes { id displayName inventoryItem { id tracked inventoryLevels(first: 10) ` + levelsFields + ` } }
  pageInfo { hasNextPage endCursor }
 }
}`

const levelsQuery = `query DipperLevels($id: ID!, $after: String!) {
 inventoryItem(id: $id) { id tracked inventoryLevels(first: 100, after: $after) ` + levelsFields + ` }
}`

var errIncomplete = errors.New("incomplete or repeated Shopify inventory data; no results returned")

type page[T any] struct {
	Nodes    []T
	PageInfo struct {
		HasNextPage *bool
		EndCursor   string
	}
}

func (p page[T]) next() (string, error) {
	if p.Nodes == nil || p.PageInfo.HasNextPage == nil {
		return "", errIncomplete
	}
	if !*p.PageInfo.HasNextPage {
		return "", nil
	}
	if p.PageInfo.EndCursor == "" || len(p.Nodes) == 0 {
		return "", errIncomplete
	}
	return p.PageInfo.EndCursor, nil
}

type inventoryItem struct {
	ID              string
	Tracked         *bool
	InventoryLevels page[locationLevel]
}

type locationLevel struct {
	Location struct {
		ID       string
		IsActive *bool
	}
	Quantities []struct {
		Name     string
		Quantity *int32
	}
}

type variantNode struct {
	ID, DisplayName string
	InventoryItem   inventoryItem
}

func (a admin) variants(ctx context.Context) ([]variant, error) {
	var all []variant
	seen := map[string]bool{}
	var vars map[string]string
	for {
		var data struct{ ProductVariants page[variantNode] }
		if err := a.fetch(ctx, variantsQuery, vars, &data); err != nil {
			return nil, err
		}
		next, err := data.ProductVariants.next()
		if err != nil {
			return nil, err
		}
		for _, node := range data.ProductVariants.Nodes {
			item := node.InventoryItem
			if node.ID == "" || seen[node.ID] || node.DisplayName == "" || item.ID == "" || item.Tracked == nil {
				return nil, errIncomplete
			}
			seen[node.ID] = true
			v := variant{ID: node.ID, Title: node.DisplayName, Tracked: *item.Tracked}
			if v.Tracked {
				v.Inventory, err = a.levels(ctx, item)
				if err != nil {
					return nil, err
				}
			}
			all = append(all, v)
		}
		if next == "" {
			return all, nil
		}
		vars = map[string]string{"after": next}
	}
}

func (a admin) levels(ctx context.Context, item inventoryItem) ([]level, error) {
	var all []level
	seen := map[string]bool{}
	for {
		next, err := item.InventoryLevels.next()
		if err != nil {
			return nil, err
		}
		for _, node := range item.InventoryLevels.Nodes {
			loc := node.Location
			if loc.ID == "" || seen[loc.ID] || loc.IsActive == nil {
				return nil, errIncomplete
			}
			seen[loc.ID] = true
			if !*loc.IsActive {
				continue
			}
			q := node.Quantities
			if len(q) != 1 || q[0].Name != "available" || q[0].Quantity == nil {
				return nil, errIncomplete
			}
			all = append(all, level{loc.ID, *q[0].Quantity})
		}
		if next == "" {
			return all, nil
		}
		var data struct{ InventoryItem inventoryItem }
		vars := map[string]string{"id": item.ID, "after": next}
		if err := a.fetch(ctx, levelsQuery, vars, &data); err != nil {
			return nil, err
		}
		if data.InventoryItem.ID != item.ID || data.InventoryItem.Tracked == nil || !*data.InventoryItem.Tracked {
			return nil, errIncomplete
		}
		item = data.InventoryItem
	}
}
