package shopify

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ask-dipper/dipper/internal/query"
)

const apiVersion = "2026-10"

// Only connector-owned queries cross the network. The workspace selects fields
// from the smaller schema below, never from arbitrary Admin API objects.
const verifyQuery = `query DipperVerify {
 shop { id name myshopifyDomain ianaTimezone }
 currentAppInstallation { accessScopes { handle } }
}`

type admin struct{ domain, token string }

func (a admin) fetch(ctx context.Context, document string, variables map[string]string, into any) error {
	body, err := json.Marshal(struct {
		Query     string            `json:"query"`
		Variables map[string]string `json:"variables,omitempty"`
	}{document, variables})
	if err != nil {
		return err
	}
	// A throttled read is safe to repeat at the same cursor. Never consume
	// partial data or replay the pages we already have.
	for attempt := 0; ; attempt++ {
		delay, err := a.attempt(ctx, body, into)
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return errTimeout
		}
		if err != nil || delay == 0 {
			return err
		}
		if attempt >= 3 || delay > time.Minute {
			return errors.New("the Shopify rate limit was reached; try the query later")
		}
		select {
		case <-time.After(delay):
		case <-ctx.Done():
			if errors.Is(ctx.Err(), context.DeadlineExceeded) {
				return errTimeout
			}
			return ctx.Err()
		}
	}
}

var errTimeout = errors.New("timed out reading Shopify; no results returned")

type envelope struct {
	Data       json.RawMessage
	Errors     []struct{ Extensions struct{ Code string } }
	Extensions struct {
		Cost struct {
			RequestedQueryCost float64
			ThrottleStatus     struct{ CurrentlyAvailable, RestoreRate float64 }
		}
	}
}

func (r envelope) retryAfter() time.Duration {
	if len(r.Errors) == 0 {
		return 0
	}
	for _, failure := range r.Errors {
		if failure.Extensions.Code != "THROTTLED" {
			return 0
		}
	}
	cost := r.Extensions.Cost
	status := cost.ThrottleStatus
	if status.RestoreRate > 0 && cost.RequestedQueryCost > status.CurrentlyAvailable {
		seconds := math.Ceil((cost.RequestedQueryCost - status.CurrentlyAvailable) / status.RestoreRate)
		return time.Duration(min(seconds, 61)) * time.Second
	}
	return time.Second
}

func (a admin) attempt(ctx context.Context, body []byte, into any) (time.Duration, error) {
	url := "https://" + a.domain + "/admin/api/" + apiVersion + "/graphql.json"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return 0, errors.New("could not prepare Shopify request")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Shopify-Access-Token", a.token)
	client := http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return 0, errTimeout
		}
		return 0, errors.New("could not reach Shopify securely")
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode == http.StatusTooManyRequests {
		seconds, err := strconv.Atoi(resp.Header.Get("Retry-After"))
		if err != nil || seconds < 1 {
			seconds = 1
		}
		return time.Duration(min(seconds, 61)) * time.Second, nil
	}
	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("request to Shopify returned HTTP %d; check the store and read permissions", resp.StatusCode)
	}
	if resp.Header.Get("X-Shopify-API-Version") != apiVersion {
		return 0, errors.New("could not verify the Shopify API version")
	}
	const maxBytes = 8 << 20
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if errors.Is(err, context.DeadlineExceeded) {
		return 0, errTimeout
	}
	var result envelope
	if err != nil || len(raw) > maxBytes || json.Unmarshal(raw, &result) != nil {
		return 0, errors.New("could not read a complete Shopify response")
	}
	if delay := result.retryAfter(); delay != 0 {
		return delay, nil
	}
	if len(result.Errors) != 0 || len(result.Data) == 0 || string(result.Data) == "null" || json.Unmarshal(result.Data, into) != nil {
		return 0, errors.New("received incomplete data or GraphQL errors from Shopify; no results returned")
	}
	return 0, nil
}

var shopID = regexp.MustCompile(`^gid://shopify/Shop/[0-9]+$`)

// OpenLive authenticates the account for this command only. Never put the
// token on Config: that object is written into the workspace.
func (c *Config) OpenLive(ctx context.Context, token string) (query.Source, error) {
	if c.Simulation || c.Validate() != nil {
		return query.Source{}, errors.New("invalid live store settings")
	}
	if token == "" || strings.ContainsAny(token, " \t\r\n") || strings.HasPrefix(token, "demo-") {
		return query.Source{}, errors.New("expected a live Shopify Admin access token")
	}
	api := admin{domain: c.Store, token: token}
	var access struct {
		Shop                   struct{ ID, Name, MyshopifyDomain, IanaTimezone string }
		CurrentAppInstallation struct{ AccessScopes []struct{ Handle string } }
	}
	if err := api.fetch(ctx, verifyQuery, nil, &access); err != nil {
		return query.Source{}, err
	}
	s := access.Shop
	if !shopID.MatchString(s.ID) || s.MyshopifyDomain != c.Store || s.Name == "" || s.IanaTimezone == "" {
		return query.Source{}, errors.New("could not verify this store's identity with Shopify")
	}
	granted := map[string]bool{}
	for _, scope := range access.CurrentAppInstallation.AccessScopes {
		if !strings.HasPrefix(scope.Handle, "read_") || scope.Handle == "read_" {
			return query.Source{}, errors.New("write or unrecognized permissions refused; use a read-only Shopify app")
		}
		granted[scope.Handle] = true
	}
	scopes := []string{"read_products", "read_inventory", "read_locations"}
	if c.salesEnabled() {
		scopes = append(scopes, "read_orders", "read_returns")
	}
	for _, required := range scopes {
		if !granted[required] {
			return query.Source{}, fmt.Errorf("missing Shopify permission %s", required)
		}
	}
	reader := &liveStore{Shop: shop{s.Name, s.MyshopifyDomain, s.IanaTimezone}, api: api, sales: c.salesEnabled(), allOrders: granted["read_all_orders"]}
	return query.Source{ID: s.ID, Name: s.Name, Reader: reader}, nil
}

type liveStore struct {
	Shop             shop
	api              admin
	sales, allOrders bool
}

// ValidateLiveQuery rejects invalid requests before prompting for access.
// Execute with empty local resolvers to catch missing variables and ambiguous
// operations as well as errors in the document.
func (c *Config) ValidateLiveQuery(ctx context.Context, r query.Request) error {
	return validateDocument(ctx, r, c.salesEnabled())
}

func (s *liveStore) Today() (time.Time, error) {
	loc, err := time.LoadLocation(s.Shop.IanaTimezone)
	if err != nil || s.Shop.IanaTimezone == "" || s.Shop.IanaTimezone == "Local" {
		return time.Time{}, errors.New("could not verify the store's time zone")
	}
	return time.Now().In(loc), nil
}

func (s *liveStore) Read(ctx context.Context, r query.Request) (query.Result, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	d := &selection{
		Shop:     s.Shop,
		variants: sync.OnceValues(func() ([]variant, error) { return s.api.variants(ctx) }),
		sales:    sync.OnceValues(func() ([]sale, error) { return s.orders(ctx, r) }),
	}
	return d.execute(ctx, r, s.sales)
}
