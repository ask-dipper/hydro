package shopify

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/ask-dipper/dipper/internal/query"
)

type responder func(*http.Request) (*http.Response, error)

func (r responder) RoundTrip(req *http.Request) (*http.Response, error) { return r(req) }

// Use the actual client and GraphQL resolvers. Intercept only the HTTP exchange.
func intercept(t *testing.T, r responder) {
	t.Helper()
	old := http.DefaultTransport
	http.DefaultTransport = r
	t.Cleanup(func() { http.DefaultTransport = old })
}

func response(body string) *http.Response {
	header := make(http.Header)
	header.Set("X-Shopify-API-Version", apiVersion)
	return &http.Response{StatusCode: 200, Header: header, Body: io.NopCloser(strings.NewReader(body))}
}

func TestRejectInvalidStoreBeforeSending(t *testing.T) {
	intercept(t, func(*http.Request) (*http.Response, error) {
		t.Fatal("made a request to an unverified domain")
		return nil, nil
	})
	for _, host := range []string{"other.example", "https://abc.myshopify.com", "x.y.myshopify.com", "x.myshopify.com:443", "a@x.myshopify.com", "x.myshopify.com/", "-x.myshopify.com", "outlet.myshopify.com"} {
		var c Config
		c.ConfigureLive(host, nil)
		if _, err := c.OpenLive(t.Context(), "dummy"); err == nil {
			t.Errorf("accepted %s", host)
		}
	}
}

func TestRefuseRedirectsAndFailedVerification(t *testing.T) {
	const base = `{"data":{"shop":{"id":"gid://shopify/Shop/1","name":"Example","myshopifyDomain":"test.myshopify.com","ianaTimezone":"UTC"},"currentAppInstallation":{"accessScopes":[{"handle":"read_products"},{"handle":"read_locations"},{"handle":"read_inventory"}]}}}`
	for _, tc := range []struct {
		name, body string
		status     int
	}{
		{"wrong domain", strings.Replace(base, "test.myshopify.com", "other.myshopify.com", 1), 200},
		{"missing access", strings.Replace(base, "read_inventory", "read_reports", 1), 200},
		{"extra write", strings.Replace(base, "read_inventory", "read_inventory\"},{\"handle\":\"write_orders", 1), 200},
		{"unrecognized permission", strings.Replace(base, "read_inventory", "unrecognized", 1), 200},
		{"partial", strings.Replace(base, `{"data":`, `{"errors":[{"message":"sensitive"}],"data":`, 1), 200},
		{"redirect", base, 307},
		{"wrong version", base, 200},
		{"authentication", "sensitive", 401},
		{"unavailable", "sensitive", 503},
		{"network", "sensitive", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			intercept(t, func(*http.Request) (*http.Response, error) {
				calls++
				if tc.status == 0 {
					return nil, errors.New("sensitive")
				}
				r := response(tc.body)
				r.StatusCode = tc.status
				if tc.name == "wrong version" {
					r.Header.Set("X-Shopify-API-Version", "unexpected")
				}
				r.Header.Set("Location", "https://other.example/")
				return r, nil
			})
			var c Config
			c.ConfigureLive("test.myshopify.com", nil)
			if _, err := c.OpenLive(t.Context(), "sensitive"); err == nil || strings.Contains(err.Error(), "sensitive") || calls != 1 {
				t.Fatalf("calls %d, error %v", calls, err)
			}
		})
	}
}

const (
	firstVariants = `{"data":{"productVariants":{"nodes":[{"id":"one","displayName":"Mug","inventoryItem":{"id":"item","tracked":true,"inventoryLevels":{"nodes":[{"location":{"id":"north","isActive":true},"quantities":[{"name":"available","quantity":2}]}],"pageInfo":{"hasNextPage":true,"endCursor":"more-levels"}}}}],"pageInfo":{"hasNextPage":true,"endCursor":"more-variants"}}}}`
	moreLevels    = `{"data":{"inventoryItem":{"id":"item","tracked":true,"inventoryLevels":{"nodes":[{"location":{"id":"south","isActive":true},"quantities":[{"name":"available","quantity":4}]},{"location":{"id":"closed","isActive":false},"quantities":[{"name":"available","quantity":10}]}],"pageInfo":{"hasNextPage":false}}}}}`
	moreVariants  = `{"data":{"productVariants":{"nodes":[{"id":"two","displayName":"Digital card","inventoryItem":{"id":"other","tracked":false}}],"pageInfo":{"hasNextPage":false}}}}`
)

const throttled = `{"errors":[{"extensions":{"code":"THROTTLED"}}],"extensions":{"cost":{"requestedQueryCost":300,"throttleStatus":{"currentlyAvailable":180,"restoreRate":50}}}}`

func TestThrottledPage(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		calls := 0
		intercept(t, func(r *http.Request) (*http.Response, error) {
			calls++
			switch calls {
			case 1:
				return response(firstVariants), nil
			case 2:
				return response(moreLevels), nil
			}
			var req struct{ Variables map[string]string }
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Variables["after"] != "more-variants" {
				t.Errorf("wrong cursor on attempt %d", calls)
			}
			if calls == 3 {
				return response(throttled), nil
			}
			if calls == 4 {
				r := response("")
				r.StatusCode = 429
				r.Header.Set("Retry-After", "2")
				return r, nil
			}
			return response(moreVariants), nil
		})
		start := time.Now()
		rows, err := (admin{domain: "test.myshopify.com"}).variants(t.Context())
		if err != nil || len(rows) != 2 || calls != 5 || time.Since(start) != 5*time.Second {
			t.Fatalf("got %d rows in %d calls, waited %s: %v", len(rows), calls, time.Since(start), err)
		}
	})
}

func TestThrottleStops(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		calls := 0
		intercept(t, func(*http.Request) (*http.Response, error) { calls++; return response(throttled), nil })
		api := admin{domain: "test.myshopify.com"}
		rows, err := api.variants(t.Context())
		if err == nil || !strings.Contains(err.Error(), "rate limit") || rows != nil || calls != 4 {
			t.Fatalf("got %d calls, %v", calls, err)
		}
		ctx, cancel := context.WithTimeout(t.Context(), time.Second)
		defer cancel()
		if _, err := api.variants(ctx); !errors.Is(err, errTimeout) || calls != 5 {
			t.Fatalf("deadline: %d calls, %v", calls, err)
		}
	})
}

func TestInventoryPagination(t *testing.T) {
	for _, tc := range []struct{ name, first, second, last string }{
		{"complete", firstVariants, moreLevels, moreVariants},
		{"missing quantity", strings.Replace(firstVariants, `"quantity":2`, `"quantity":null`, 1), moreLevels, moreVariants},
		{"wrong item", firstVariants, strings.Replace(moreLevels, `"item"`, `"another"`, 1), moreVariants},
		{"missing cursor", strings.Replace(firstVariants, `"more-levels"`, `null`, 1), moreLevels, moreVariants},
		{"repeated location", firstVariants, strings.Replace(moreLevels, "south", "north", 1), moreVariants},
		{"repeated variant", firstVariants, moreLevels, firstVariants},
		{"last page failed", firstVariants, moreLevels, `{"errors":[{"message":"sensitive"}]}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			intercept(t, func(r *http.Request) (*http.Response, error) {
				var req struct {
					Query     string
					Variables map[string]string
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
					return nil, err
				}
				calls++
				switch {
				case req.Query == variantsQuery && req.Variables["after"] == "":
					return response(tc.first), nil
				case req.Query == levelsQuery && req.Variables["id"] == "item" && req.Variables["after"] == "more-levels":
					return response(tc.second), nil
				case req.Query == variantsQuery && req.Variables["after"] == "more-variants":
					return response(tc.last), nil
				default:
					t.Error("unexpected request")
					return nil, errors.New("unexpected request")
				}
			})
			s := &liveStore{api: admin{domain: "test.myshopify.com", token: "unused"}}
			for _, text := range []string{"mutation{delete}", "{customers{name}}", "{sales{date}}"} {
				if _, err := s.Read(t.Context(), query.Request{Text: text}); err == nil || calls != 0 {
					t.Fatalf("invalid query sent: %s", text)
				}
			}
			result, err := s.Read(t.Context(), query.Request{Text: `{variants{id tracked inventory{locationId available}} also:variants{id}}`})
			if tc.name != "complete" {
				if err == nil || strings.Contains(err.Error(), "sensitive") || len(result.Data) != 0 {
					t.Fatalf("partial results: %s %v", result.Data, err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			want := `{"variants":[{"id":"one","tracked":true,"inventory":[{"locationId":"north","available":2},{"locationId":"south","available":4}]},{"id":"two","tracked":false,"inventory":[]}],"also":[{"id":"one"},{"id":"two"}]}`
			if string(result.Data) != want || calls != 3 {
				t.Fatalf("%d requests: %s", calls, result.Data)
			}
		})
	}
}
