package shopify

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/ask-dipper/dipper/internal/query"
)

func TestSalesPeriod(t *testing.T) {
	now := time.Date(2026, 4, 1, 6, 0, 0, 0, time.UTC)
	valid := query.Request{From: "2026-03-08", To: "2026-03-09"}
	dates, err := salesPeriod(valid, "America/Denver", false, now)
	if err != nil || dates.end.Sub(dates.start) != 23*time.Hour {
		t.Fatalf("expected a 23-hour local day: %v %v", dates, err)
	}
	for _, tc := range []struct {
		request query.Request
		zone    string
		history bool
	}{
		{valid, "unknown/zone", true},
		{query.Request{From: "2026-01-01", To: "2026-02-01"}, "UTC", false},
		{query.Request{From: "2026-04-01", To: "2026-04-02"}, "UTC", true},
	} {
		if _, err := salesPeriod(tc.request, tc.zone, tc.history, now); err == nil {
			t.Errorf("accepted %+v", tc)
		}
	}
}

func TestMidnightTransition(t *testing.T) {
	now := time.Date(2025, 10, 1, 0, 0, 0, 0, time.UTC)
	before, err := salesPeriod(query.Request{From: "2025-09-06", To: "2025-09-07"}, "America/Santiago", false, now)
	if err != nil {
		t.Fatal(err)
	}
	day, err := salesPeriod(query.Request{From: "2025-09-07", To: "2025-09-08"}, "America/Santiago", false, now)
	if err != nil || !before.end.Equal(day.start) || day.start.Hour() != 1 || day.end.Sub(day.start) != 23*time.Hour {
		t.Fatalf("skipped midnight: %v %v %v", before, day, err)
	}
	fall, err := salesPeriod(query.Request{From: "2025-11-02", To: "2025-11-03"}, "America/Havana", true, now.AddDate(2, 0, 0))
	if err != nil || fall.end.Sub(fall.start) != 25*time.Hour {
		t.Fatalf("repeated midnight: %v %v", fall, err)
	}
}

func TestSalesPermissions(t *testing.T) {
	const body = `{"data":{"shop":{"id":"gid://shopify/Shop/2","name":"Example","myshopifyDomain":"demo.myshopify.com","ianaTimezone":"UTC"},"currentAppInstallation":{"accessScopes":[{"handle":"read_products"},{"handle":"read_inventory"},{"handle":"read_locations"},{"handle":"read_orders"},{"handle":"read_returns"},{"handle":"read_all_orders"}]}}}`
	const text = `query($from:String!, $to:String!){sales(from:$from,to:$to){variantId fulfilled returned}}`
	request := query.Request{From: "2000-01-01", To: "2000-01-02", Text: text}
	var c Config
	c.ConfigureLive("demo.myshopify.com", nil)
	if err := c.ValidateLiveQuery(t.Context(), request); err == nil {
		t.Fatal("unrequested access to sales")
	}
	c.ConfigureLive("demo.myshopify.com", []string{"inventory", "products", "orders"})
	if err := c.ValidateLiveQuery(t.Context(), request); err != nil {
		t.Fatal(err)
	}
	reply := body
	calls := 0
	intercept(t, func(req *http.Request) (*http.Response, error) {
		calls++
		var in struct{ Query string }
		if err := json.NewDecoder(req.Body).Decode(&in); err != nil {
			return nil, err
		}
		switch in.Query {
		case verifyQuery:
			return response(reply), nil
		case countOrders:
			return response(`{"data":{"ordersCount":{"count":0,"precision":"EXACT"}}}`), nil
		default:
			return nil, errors.New("unexpected request")
		}
	})
	for _, permission := range []string{"read_orders", "read_returns"} {
		reply = strings.Replace(body, permission, "read_reports", 1)
		if _, err := c.OpenLive(t.Context(), "fixture"); err == nil || !strings.Contains(err.Error(), permission) {
			t.Errorf("expected missing permission %s: %v", permission, err)
		}
	}
	reply = strings.Replace(body, "read_all_orders", "read_reports", 1)
	source, err := c.OpenLive(t.Context(), "fixture")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := source.Read(t.Context(), request); err == nil || !strings.Contains(err.Error(), "read_all_orders") || calls != 3 {
		t.Fatalf("historical read: %d calls, %v", calls, err)
	}
	reply = body
	source, err = c.OpenLive(t.Context(), "fixture")
	if err != nil {
		t.Fatal(err)
	}
	out, err := source.Read(t.Context(), request)
	if err != nil || string(out.Data) != `{"sales":[]}` || calls != 5 {
		t.Fatalf("zero sales: %s, %v", out.Data, err)
	}
}

func TestLiveSales(t *testing.T) {
	// One Denver day spans two UTC dates. A split shipment, two pages of
	// returns, a missing item and a refund without physical return all matter.
	const search = "created_at:>='2026-05-01T06:00:00Z' AND created_at:<'2026-05-02T06:00:00Z'"
	dates, err := salesPeriod(query.Request{From: "2026-05-01", To: "2026-05-02"}, "America/Denver", true, time.Date(2026, 5, 3, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	type step struct{ document, id, after, file string }
	steps := []step{
		{countOrders, "", "", "count"},
		{ordersQuery, "", "", "orders-first"},
		{moreShipmentLines, "shipment1", "cursor1", "shipment"},
		{moreOrderReturns, "order1", "cursor2", "returns"},
		{reverseOrders, "return1", "", "reverse-first"},
		{reverseOrders, "return1", "cursor4", "reverse-last"},
		{moreReverseLines, "reverse1", "cursor3", "reverse-lines"},
		{refundQuery, "refund1", "", "linked"},
		{ordersQuery, "", "orders2", "orders-last"},
		{splitShipments, "order2", "", "split"},
		{refundQuery, "refund2", "", "standalone"},
		{moreRefundLines, "refund2", "cursor5", "more-refund-lines"},
	}
	files := map[string]string{"count": `{"data":{"ordersCount":{"count":4,"precision":"EXACT"}}}`}
	for _, s := range steps[1:] {
		b, err := os.ReadFile("testdata/" + s.file + ".json")
		if err != nil {
			t.Fatal(err)
		}
		files[s.file] = string(b)
	}
	for _, tc := range []struct{ name, file, from, to string }{
		{"complete", "", "", ""},
		{"inexact count", "count", "EXACT", "AT_LEAST"},
		{"truncated result", "count", `"count":4`, `"count":5`},
		{"out of period", "orders-last", "05:59:59Z", "06:00:00Z"},
		{"duplicate order", "orders-last", "order2", "order1"},
		{"missing quantity", "shipment", `"quantity": 7`, `"quantity": null`},
		{"duplicate line", "shipment", "line2", "line1"},
		{"wrong parent", "shipment", "shipment1", "different"},
		{"unknown fulfillment", "reverse-lines", "line1", "line9"},
		{"unknown disposition", "reverse-first", "RESTOCKED", "UNKNOWN"},
		{"too many returns", "reverse-lines", `"quantity": 1`, `"quantity": 18`},
		{"unknown return", "linked", "return1", "return7"},
		{"conflicting return quantities", "linked", `"quantity": 3`, `"quantity": 5`},
		{"undetermined refund", "standalone", "RETURN", "LEGACY_RESTOCK"},
		{"excess refund", "standalone", `"quantity": 2`, `"quantity": 20`},
		{"missing link field", "standalone", `"return": null`, `"other": null`},
		{"duplicate refund line", "more-refund-lines", "cancel", "restock"},
		{"incomplete split", "split", `"count": 4`, `"count": 5`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			intercept(t, func(req *http.Request) (*http.Response, error) {
				if calls >= len(steps) {
					t.Error("unexpected extra page")
					return nil, errors.New("extra page")
				}
				want := steps[calls]
				calls++
				var in struct {
					Query     string
					Variables map[string]string
				}
				if err := json.NewDecoder(req.Body).Decode(&in); err != nil {
					return nil, err
				}
				if in.Query != want.document || in.Variables["id"] != want.id || in.Variables["after"] != want.after {
					t.Errorf("unexpected request for %s: %+v", want.file, in)
				}
				if want.id == "" && in.Variables["search"] != search {
					t.Error("wrong UTC range")
				}
				body := files[want.file]
				if want.file == tc.file {
					if !strings.Contains(body, tc.from) {
						t.Errorf("missing test value: %q", tc.from)
					}
					body = strings.Replace(body, tc.from, tc.to, 1)
				}
				return response(body), nil
			})
			rows, err := (admin{domain: "test.myshopify.com"}).sales(t.Context(), dates)
			if tc.file != "" {
				if err == nil || rows != nil {
					t.Fatalf("incorrect sales published: %v", rows)
				}
				return
			}
			want := []sale{{"2026-05-01", "v1", 34, 6}, {"2026-05-01", "v2", 7, 0}}
			if err != nil || calls != len(steps) || !slices.Equal(rows, want) {
				t.Fatalf("got %+v in %d requests: %v", rows, calls, err)
			}
		})
	}
}
