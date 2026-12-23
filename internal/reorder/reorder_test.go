package reorder

import (
	"strings"
	"testing"
	"time"

	"github.com/ask-dipper/hydro/internal/stock"
)

var (
	settings = Settings{SalesDays: 60, MinHistoryDays: 14, DeliveryDays: 14, CoverDays: 30}
	today    = stock.DayOf(time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC), time.UTC)
)

type sale struct{ daysAgo, sold, returned int }

// steady sells the same number every day over the given days.
func steady(from, to, each int) (all []sale) {
	for day := from; day >= to; day-- {
		all = append(all, sale{day, each, 0})
	}
	return all
}

func TestSuggest(t *testing.T) {
	n := func(i int) *int { return &i }
	for name, c := range map[string]struct {
		available, incoming *int
		createdAgo          int
		sales               []sale
		quantity            int
		reason, doubt       string
	}{
		// 2 a day for 44 days is 88.
		"runs out before a delivery": {n(20), n(0), 400, steady(60, 1, 2), 68, "takes 88, so order 68", ""},
		"plenty left":                {n(200), n(0), 400, steady(60, 1, 2), 0, "outlasts a delivery", ""},
		// 28 lasts exactly 14 days. One more doesn't need an order today.
		"lasts until the day it arrives": {n(28), n(0), 400, steady(60, 1, 2), 60, "so order 60", ""},
		"lasts a day longer":             {n(29), n(0), 400, steady(60, 1, 2), 0, "about 14 days' worth", ""},
		"already on its way":             {n(10), n(80), 400, steady(60, 1, 2), 0, "80 on the way", ""},
		"too little on its way":          {n(10), n(5), 400, steady(60, 1, 2), 73, "so order 73", ""},
		"oversold":                       {n(-3), n(0), 400, steady(60, 1, 2), 91, "-3 in stock", ""},
		// 1 sold in 60 days needs 44/60 of one, which is one.
		"rounds up":     {n(0), n(0), 400, []sale{{30, 1, 0}}, 1, "so order 1", ""},
		"no sales":      {n(9), n(0), 400, nil, 0, "nothing sold in 60 days", ""},
		"missing count": {nil, n(0), 400, steady(60, 1, 2), 0, "is missing", ""},
		// Everything sold came back.
		"all returned":           {n(0), n(0), 400, []sale{{30, 4, 4}}, 0, "nothing sold", ""},
		"too new":                {n(6), n(0), 7, steady(7, 1, 2), 0, "only 7 days of history", ""},
		"new but long enough":    {n(6), n(0), 20, steady(20, 1, 2), 82, "sold 40 in 20 days", ""},
		"sold before its record": {n(20), n(0), 0, steady(60, 1, 2), 68, "sold 120 in 60 days", ""},
		"today does not count":   {n(9), n(0), 400, []sale{{0, 50, 0}}, 0, "nothing sold", ""},
		"nor does before":        {n(9), n(0), 400, []sale{{61, 50, 0}}, 0, "nothing sold", ""},
		"one bulk order":         {n(12), n(0), 400, append(steady(60, 1, 1), sale{21, 60, 0}), 76, "sold 120", "one order on 2026-12-01 was 60 of the 120 sold"},
		"was sold out":           {n(0), n(0), 400, steady(60, 31, 2), 44, "sold 60 in 60", "no sales for 30 days"},
		"growing":                {n(10), n(0), 400, append(steady(60, 15, 1), steady(14, 1, 4)...), 65, "sold 102", "sold 4.0 a day, against 1.0"},
		"fading":                 {n(10), n(0), 400, append(steady(60, 15, 3), steady(14, 1, 0)...), 92, "sold 138", "sold 0.0 a day, against 3.0"},
		"many returns":           {n(0), n(0), 400, []sale{{40, 5, 3}, {30, 5, 2}, {20, 5, 2}}, 6, "sold 8 in 60", "7 of 15 sold were returned"},
	} {
		t.Run(name, func(t *testing.T) {
			v := stock.Variant{ID: "v", Counts: []stock.Count{{Available: c.available, Incoming: c.incoming}}}
			in := stock.Sales{
				Until:    today,
				Zone:     "UTC",
				Products: []stock.Product{{CreatedAt: time.Date(2026, 12, 22-c.createdAgo, 12, 0, 0, 0, time.UTC), Variants: []stock.Variant{v}}},
				Sales:    []stock.Sale{{Variant: "another", Day: today.Add(-3), Sold: 1000}},
			}
			for _, s := range c.sales {
				in.Sales = append(in.Sales, stock.Sale{Variant: "v", Day: today.Add(-s.daysAgo), Sold: s.sold, Returned: s.returned})
			}
			all, err := Suggest(settings, in)
			if err != nil {
				t.Fatal(err)
			}
			got := all[0]
			if got.Quantity != c.quantity || !strings.Contains(strings.Join(got.Reasons, "\n"), c.reason) {
				t.Errorf("want %d because %q, got %d because %q", c.quantity, c.reason, got.Quantity, got.Reasons)
			}
			if doubts := strings.Join(got.Doubts, "\n"); (c.doubt == "") != (doubts == "") || !strings.Contains(doubts, c.doubt) {
				t.Errorf("want doubt %q, got %q", c.doubt, doubts)
			}
		})
	}
}

func TestSettings(t *testing.T) {
	if err := settings.Check(); err != nil {
		t.Error(err)
	}
	for _, s := range []Settings{{61, 14, 14, 30}, {60, 61, 14, 30}, {60, 0, 14, 30}, {60, 14, -1, 30}, {60, 14, 14, 0}, {}} {
		if s.Check() == nil {
			t.Errorf("want %+v refused", s)
		}
	}
}

// An order of ours must stay visible beside a delivery the store expects, or the
// same stock is bought twice.
func TestOrderedBesideAnotherDelivery(t *testing.T) {
	n := func(i int) *int { return &i }
	for name, c := range map[string]struct {
		incoming, placed, have int
		reason, doubt          string
	}{
		"larger delivery":  {135, 75, 210, "210 on the way (75 of them ordered through Hydro)", "counted twice"},
		"smaller delivery": {10, 75, 85, "85 on the way (75 of them ordered through Hydro)", "counted twice"},
		"no delivery":      {0, 75, 75, "75 on the way (ordered through Hydro)", ""},
	} {
		t.Run(name, func(t *testing.T) {
			v := stock.Variant{ID: "v", Counts: []stock.Count{{Available: n(0), Incoming: n(c.incoming)}}}
			got := suggest(settings, stock.Product{}, v, []stock.Sale{{Variant: "v", Day: today.Add(-3), Sold: 60}}, c.placed, today.Add(-60), today)
			if got.Have != c.have || !strings.Contains(strings.Join(got.Reasons, "\n"), c.reason) {
				t.Errorf("want %d because %q, got %d because %q", c.have, c.reason, got.Have, got.Reasons)
			}
			if doubts := strings.Join(got.Doubts, "\n"); strings.Contains(doubts, "counted twice") != (c.doubt != "") {
				t.Errorf("want doubt %q, got %q", c.doubt, doubts)
			}
		})
	}
}
