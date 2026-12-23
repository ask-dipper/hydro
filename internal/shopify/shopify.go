// Package shopify reads one collection from a Shopify store. It cannot write.
package shopify

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/ask-dipper/dipper/internal/stock"
)

const (
	apiPath       = "/admin/api/2026-10/graphql.json"
	maxResponse   = 10 << 20
	maxThrottled  = 10
	maxThrottling = 20 * time.Second
)

// Store reads one collection with one access token.
type Store struct {
	source, token, collection string
	client                    *http.Client
}

// New checks the address before the token can be sent to it.
func New(shop, collection, token string) (*Store, error) {
	u, err := url.Parse(shop)
	if err != nil || u.Host == "" || u.User != nil || strings.Trim(u.Path, "/") != "" || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("--shop must be an address such as https://example.myshopify.com")
	}
	ip := net.ParseIP(u.Hostname())
	practice := u.Scheme == "http" && ip != nil && ip.IsLoopback()
	live := u.Scheme == "https" && u.Port() == "" && strings.HasSuffix(u.Hostname(), ".myshopify.com")
	if !practice && !live {
		return nil, errors.New("--shop must be https://NAME.myshopify.com, or http://127.0.0.1:PORT for a practice store")
	}
	if !strings.HasPrefix(collection, "gid://shopify/Collection/") {
		return nil, errors.New("--collection must be an ID such as gid://shopify/Collection/1001")
	}
	return &Store{
		source: u.Scheme + "://" + u.Host, token: token, collection: collection,
		client: &http.Client{
			Timeout: 30 * time.Second,
			// Following a redirect would send the token to another address.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}, nil
}

// Connection asks the store what the token allows. It refuses a token that can
// do more than read, so a leak or a bug cannot change the store.
func (s *Store) Connection(ctx context.Context) (stock.Connection, error) {
	var data struct {
		CurrentAppInstallation struct {
			AccessScopes []struct {
				Handle string `json:"handle"`
			} `json:"accessScopes"`
		} `json:"currentAppInstallation"`
		Collection *stock.Item `json:"collection"`
	}
	if err := s.query(ctx, "Access", accessQuery, map[string]any{"collection": s.collection}, &data); err != nil {
		return stock.Connection{}, err
	}
	var access, extra []string
	for _, scope := range data.CurrentAppInstallation.AccessScopes {
		access = append(access, scope.Handle)
		if !strings.HasPrefix(scope.Handle, "read_") {
			extra = append(extra, scope.Handle)
		}
	}
	slices.Sort(access)
	if len(extra) > 0 {
		return stock.Connection{}, fmt.Errorf("this token can do more than read the store (%s); use one with only read_products, read_inventory and read_locations", strings.Join(extra, ", "))
	}
	if data.Collection == nil {
		return stock.Connection{}, fmt.Errorf("the store has no collection %s that this token can see", s.collection)
	}
	return stock.Connection{Source: s.source, Collection: *data.Collection, Access: access}, nil
}

type page struct {
	HasNextPage bool   `json:"hasNextPage"`
	EndCursor   string `json:"endCursor"`
}

// Stock reads every product, variant and location. Any failure discards the
// whole read.
func (s *Store) Stock(ctx context.Context) (stock.Snapshot, error) {
	started := time.Now().UTC()
	// The owner may have changed the token's permissions since the last read.
	connection, err := s.Connection(ctx)
	if err != nil {
		return stock.Snapshot{}, err
	}
	products, err := s.products(ctx)
	for i := range products {
		if err != nil {
			break
		}
		products[i].Variants, err = s.variants(ctx, products[i].ID)
	}
	if err != nil {
		return stock.Snapshot{}, fmt.Errorf("the read stopped before it was complete, so nothing from it can be used: %w", err)
	}
	return stock.Snapshot{
		Source: s.source, Collection: connection.Collection,
		Started: started, Finished: time.Now().UTC(), Complete: true, Products: products,
	}, nil
}

func (s *Store) products(ctx context.Context) ([]stock.Product, error) {
	var all []stock.Product
	seen := map[string]bool{}
	for after := ""; ; {
		var data struct {
			Collection *struct {
				Products struct {
					Nodes    []stock.Item `json:"nodes"`
					PageInfo page         `json:"pageInfo"`
				} `json:"products"`
			} `json:"collection"`
		}
		if err := s.query(ctx, "Products", productsQuery, variables("collection", s.collection, after), &data); err != nil {
			return nil, err
		}
		if data.Collection == nil {
			return nil, errors.New("the collection disappeared during the read")
		}
		for _, item := range data.Collection.Products.Nodes {
			// A repeat means the order changed between pages, so another product
			// may have been skipped.
			if seen[item.ID] {
				return nil, errors.New("the collection changed during the read; try again")
			}
			seen[item.ID] = true
			all = append(all, stock.Product{Item: item})
		}
		next := data.Collection.Products.PageInfo
		if !next.HasNextPage {
			return all, nil
		}
		if next.EndCursor == "" || next.EndCursor == after {
			return nil, errors.New("the store did not say where the next page starts")
		}
		after = next.EndCursor
	}
}

type variantNode struct {
	stock.Item
	InventoryPolicy string `json:"inventoryPolicy"`
	InventoryItem   struct {
		Tracked         bool `json:"tracked"`
		InventoryLevels struct {
			Nodes []struct {
				Location struct {
					ID   string `json:"id"`
					Name string `json:"name"`
				} `json:"location"`
				Quantities []struct {
					Name     string `json:"name"`
					Quantity *int   `json:"quantity"`
				} `json:"quantities"`
			} `json:"nodes"`
			PageInfo page `json:"pageInfo"`
		} `json:"inventoryLevels"`
	} `json:"inventoryItem"`
}

func (s *Store) variants(ctx context.Context, product string) ([]stock.Variant, error) {
	var all []stock.Variant
	for after := ""; ; {
		var data struct {
			Product *struct {
				Variants struct {
					Nodes    []variantNode `json:"nodes"`
					PageInfo page          `json:"pageInfo"`
				} `json:"variants"`
			} `json:"product"`
		}
		if err := s.query(ctx, "Variants", variantsQuery, variables("product", product, after), &data); err != nil {
			return nil, err
		}
		if data.Product == nil {
			return nil, fmt.Errorf("product %s disappeared during the read", product)
		}
		for _, node := range data.Product.Variants.Nodes {
			if node.InventoryItem.InventoryLevels.PageInfo.HasNextPage {
				return nil, fmt.Errorf("variant %s is stocked at more locations than this connector can read", node.ID)
			}
			all = append(all, node.variant())
		}
		next := data.Product.Variants.PageInfo
		if !next.HasNextPage {
			return all, nil
		}
		if next.EndCursor == "" || next.EndCursor == after {
			return nil, errors.New("the store did not say where the next page starts")
		}
		after = next.EndCursor
	}
}

func (n variantNode) variant() stock.Variant {
	// Shopify calls selling past zero "CONTINUE". Anything but a clear "DENY"
	// counts as still accepting orders.
	v := stock.Variant{Item: n.Item, Preorder: n.InventoryPolicy != "DENY"}
	for _, level := range n.InventoryItem.InventoryLevels.Nodes {
		count := stock.Count{Location: stock.Item{ID: level.Location.ID, Title: level.Location.Name}}
		for _, q := range level.Quantities {
			// Shopify still reports numbers for stock it does not track.
			if q.Name == "available" && n.InventoryItem.Tracked {
				count.Available = q.Quantity
			}
		}
		v.Counts = append(v.Counts, count)
	}
	return v
}

func variables(name, id, after string) map[string]any {
	v := map[string]any{name: id}
	if after != "" {
		v["after"] = after
	}
	return v
}

type graphQLError struct {
	Extensions struct {
		Code string `json:"code"`
	} `json:"extensions"`
}

type cost struct {
	Requested float64 `json:"requestedQueryCost"`
	Throttle  struct {
		Available float64 `json:"currentlyAvailable"`
		Restore   float64 `json:"restoreRate"`
	} `json:"throttleStatus"`
}

// wait is how long until the store can afford the query it just refused.
func (c cost) wait() time.Duration {
	if c.Throttle.Restore <= 0 {
		return time.Second
	}
	seconds := (c.Requested - c.Throttle.Available) / c.Throttle.Restore
	return min(max(time.Duration(seconds*float64(time.Second)), 50*time.Millisecond), maxThrottling)
}

// query waits and asks again only when the store says it is busy, which is safe
// for a read.
func (s *Store) query(ctx context.Context, operation, text string, vars map[string]any, data any) error {
	for range maxThrottled {
		throttled, err := s.send(ctx, operation, text, vars, data)
		if err != nil || throttled == 0 {
			return err
		}
		select {
		case <-ctx.Done():
			return errors.New("the read was cancelled")
		case <-time.After(throttled):
		}
	}
	return errors.New("the store stayed too busy to answer; try again later")
}

// send never includes the store's own error text, which is outside our control.
func (s *Store) send(ctx context.Context, operation, text string, vars map[string]any, data any) (throttled time.Duration, err error) {
	body, err := json.Marshal(map[string]any{"operationName": operation, "query": text, "variables": vars})
	if err != nil {
		return 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.source+apiPath, bytes.NewReader(body))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Shopify-Access-Token", s.token)
	resp, err := s.client.Do(req)
	if err != nil {
		return 0, fmt.Errorf("no usable answer from %s", s.source)
	}
	defer func() { _ = resp.Body.Close() }()
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized, http.StatusForbidden:
		return 0, errors.New("the store refused the token; it may have expired or been revoked, so ask the owner")
	default:
		return 0, fmt.Errorf("%s answered with HTTP status %d", s.source, resp.StatusCode)
	}

	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponse+1))
	if err != nil || len(raw) > maxResponse {
		return 0, fmt.Errorf("the answer from %s was cut short or too large", s.source)
	}
	answer := struct {
		Data       any            `json:"data"`
		Errors     []graphQLError `json:"errors"`
		Extensions struct {
			Cost cost `json:"cost"`
		} `json:"extensions"`
	}{Data: data}
	if err := json.Unmarshal(raw, &answer); err != nil {
		return 0, fmt.Errorf("the answer from %s was not in the expected form", s.source)
	}
	if len(answer.Errors) == 0 {
		return 0, nil
	}
	switch answer.Errors[0].Extensions.Code {
	case "THROTTLED":
		return answer.Extensions.Cost.wait(), nil
	case "ACCESS_DENIED":
		return 0, errors.New("the token is missing a permission; it needs read_products, read_inventory and read_locations")
	default:
		return 0, errors.New("the store rejected the request")
	}
}
