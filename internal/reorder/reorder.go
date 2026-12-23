// Package reorder suggests how much stock to buy, with arithmetic that a person
// can check by hand. It knows nothing about any particular store.
package reorder

import (
	"fmt"
	"time"
	_ "time/tzdata" // A container may have no time zones of its own.

	"github.com/ask-dipper/hydro/internal/stock"
)

// Settings are the owner's choices.
type Settings struct {
	// SalesDays is how many whole days of sales to average.
	SalesDays int `json:"sales_days"`
	// MinHistoryDays is the least history that is worth averaging.
	MinHistoryDays int `json:"min_history_days"`
	// DeliveryDays is how long an order takes to arrive.
	DeliveryDays int `json:"delivery_days"`
	// CoverDays is how long stock should last after that.
	CoverDays int `json:"cover_days"`
}

// Suggestion is the answer for one variant.
type Suggestion struct {
	Product stock.Item `json:"product"`
	Variant stock.Item `json:"variant"`
	SKU     string     `json:"sku"`
	// Quantity is how many to order. Zero means none.
	Quantity int `json:"quantity"`
	// UnitCost is in cents, or whatever the currency's hundredth is called. Nil
	// means the store gave none.
	UnitCost *int `json:"unit_cost"`
	// Sold has returns taken off.
	Sold     int `json:"sold"`
	Returned int `json:"returned"`
	Days     int `json:"days"`
	// Have is what is in stock and on its way. It means nothing unless Counted.
	Have    int  `json:"have"`
	Counted bool `json:"counted"`
	// Reasons show the arithmetic, or why there is none.
	Reasons []string `json:"reasons"`
	// Doubts are things in the sales that an average hides. They never change
	// the quantity.
	Doubts []string `json:"doubts,omitempty"`
}

const (
	recentDays = 14
	// changeFactor is how much faster or slower recent sales must be to mention.
	changeFactor = 2
	// missedSales is how many the usual pace would have made during a silence,
	// while nothing is in stock, before the silence suggests it sold out.
	missedSales = 3
)

// Suggest works out one suggestion for every variant.
func Suggest(s Settings, sales stock.Sales) ([]Suggestion, error) {
	zone, err := time.LoadLocation(sales.Zone)
	if err != nil {
		return nil, fmt.Errorf("the store's time zone %q is unknown", sales.Zone)
	}
	lines := map[string][]stock.Sale{}
	for _, line := range sales.Sales {
		lines[line.Variant] = append(lines[line.Variant], line)
	}
	ordered := map[string][]stock.Ordered{}
	for _, o := range sales.Ordered {
		ordered[o.Variant] = append(ordered[o.Variant], o)
	}
	var all []Suggestion
	for _, p := range sales.Products {
		for _, v := range p.Variants {
			placed, late := 0, ""
			for _, o := range ordered[v.ID] {
				if due := stock.DayOf(o.Due, zone); due.Before(sales.Until) {
					late = fmt.Sprintf("order %s for %d was due by %s; if it hasn't arrived, it isn't counted here", o.Order, o.Quantity, due)
				} else {
					placed += o.Quantity
				}
			}
			one := suggest(s, p, v, lines[v.ID], placed, stock.DayOf(p.CreatedAt, zone), sales.Until)
			if late != "" && one.Quantity > 0 {
				one.Doubts = append(one.Doubts, late)
			}
			all = append(all, one)
		}
	}
	return all, nil
}

// suggest works out one variant. placed is how many Hydro has ordered that
// aren't due yet, begins is the first day of the product's history, and until is
// the day after the last one counted.
func suggest(s Settings, p stock.Product, v stock.Variant, lines []stock.Sale, placed int, begins, until stock.Day) Suggestion {
	out := Suggestion{Product: p.Item, Variant: v.Item, SKU: v.SKU, UnitCost: v.UnitCost}
	stop := func(format string, args ...any) Suggestion {
		out.Reasons = append(out.Reasons, fmt.Sprintf(format, args...))
		return out
	}

	available, incoming := 0, 0
	for _, c := range v.Counts {
		if c.Available == nil || c.Incoming == nil {
			return stop("the stock count at %q is missing, so there is nothing to compare sales with", c.Location.Title)
		}
		available += *c.Available
		incoming += *c.Incoming
	}
	if len(v.Counts) == 0 {
		return stop("it has no stock count at any location, so there is nothing to compare sales with")
	}
	// The store may be expecting something else, so count both. Hiding either one
	// could buy the same stock twice.
	ours := ""
	if placed > 0 {
		ours = " (ordered through Hydro)"
		if incoming > 0 {
			ours = fmt.Sprintf(" (%d of them ordered through Hydro)", placed)
			out.Doubts = append(out.Doubts, fmt.Sprintf("if the store's %d on the way include the %d ordered through Hydro, they are counted twice and this is too low", incoming, placed))
		}
		incoming += placed
	}
	out.Have, out.Counted = available+incoming, true

	// A new product has less history than the window. Its first sale can come
	// before the store's record of it, when a shop has moved from another system.
	from := until.Add(-s.SalesDays)
	perDay := map[stock.Day]int{}
	largest := stock.Sale{}
	for _, line := range lines {
		if line.Day.Before(from) || !line.Day.Before(until) {
			continue
		}
		if line.Day.Before(begins) {
			begins = line.Day
		}
		out.Sold += line.Sold - line.Returned
		out.Returned += line.Returned
		perDay[line.Day] += line.Sold - line.Returned
		if line.Sold-line.Returned > largest.Sold-largest.Returned {
			largest = line
		}
	}
	if begins.Before(from) {
		begins = from
	}
	out.Days = until.Sub(begins)

	if out.Sold <= 0 {
		return stop("nothing sold in %d days, so there is no pace to plan with", s.SalesDays)
	}
	if out.Days < s.MinHistoryDays {
		return stop("only %d days of history, and the job asks for at least %d", out.Days, s.MinHistoryDays)
	}
	out.Doubts = append(out.Doubts, doubts(out, perDay, largest, available, begins, until)...)

	// Whole numbers throughout, so that rounding happens once and upwards.
	needed := func(days int) int { return (out.Sold*days + out.Days - 1) / out.Days }
	out.Reasons = append(out.Reasons, fmt.Sprintf("sold %d in %d days, about %.1f a day", out.Sold, out.Days, float64(out.Sold)/float64(out.Days)))
	have := fmt.Sprintf("%d in stock and %d on the way%s", available, incoming, ours)
	if out.Have > 0 {
		have += fmt.Sprintf(", about %d days' worth", out.Have*out.Days/out.Sold)
	}
	// If stock runs out on the day a delivery ordered today arrives, tomorrow is
	// too late.
	if out.Have*out.Days > out.Sold*s.DeliveryDays {
		return stop("%s, which outlasts a delivery of %d days", have, s.DeliveryDays)
	}
	out.Quantity = needed(s.DeliveryDays+s.CoverDays) - out.Have
	return stop("%s; to last %d days of delivery and %d after it takes %d, so order %d",
		have, s.DeliveryDays, s.CoverDays, needed(s.DeliveryDays+s.CoverDays), out.Quantity)
}

func doubts(out Suggestion, perDay map[stock.Day]int, largest stock.Sale, available int, begins, until stock.Day) []string {
	var found []string
	add := func(format string, args ...any) { found = append(found, fmt.Sprintf(format, args...)) }
	if one := largest.Sold - largest.Returned; one > 1 && one*2 >= out.Sold {
		add("one order on %s was %d of the %d sold", largest.Day, one, out.Sold)
	}
	if out.Returned*5 >= out.Sold+out.Returned {
		add("%d of %d sold were returned", out.Returned, out.Sold+out.Returned)
	}
	recent, last := 0, begins
	for day, sold := range perDay {
		if sold > 0 && last.Before(day) {
			last = day
		}
		if !day.Before(until.Add(-recentDays)) {
			recent += sold
		}
	}
	quiet := until.Sub(last) - 1
	soldOut := available <= 0 && out.Sold*quiet >= missedSales*(out.Days-quiet)
	if soldOut {
		add("none in stock and no sales for %d days, so it may have been sold out and the real pace higher", quiet)
	}
	// Compare paces without dividing, so that zero needs no special case.
	earlier, earlierDays := out.Sold-recent, out.Days-recentDays
	if earlierDays >= recentDays && !soldOut {
		faster := recent*earlierDays > changeFactor*earlier*recentDays
		slower := earlier*recentDays > changeFactor*recent*earlierDays
		if (faster || slower) && max(recent, earlier) >= 5 {
			add("the last %d days sold %.1f a day, against %.1f before that", recentDays,
				float64(recent)/recentDays, float64(earlier)/float64(earlierDays))
		}
	}
	return found
}

// Money writes hundredths as a decimal.
func Money(hundredths int) string {
	return fmt.Sprintf("%d.%02d", hundredths/100, hundredths%100)
}

// Check reports a setting that can't work.
func (s Settings) Check() error {
	for _, c := range []struct {
		name       string
		value, low int
		high       int
	}{
		// Shopify shows an app only the last 60 days of orders by default.
		{"sales_days", s.SalesDays, 7, 60},
		{"min_history_days", s.MinHistoryDays, 1, s.SalesDays},
		{"delivery_days", s.DeliveryDays, 0, 365},
		{"cover_days", s.CoverDays, 1, 365},
	} {
		if c.value < c.low || c.value > c.high {
			return fmt.Errorf("field %q must be from %d to %d", c.name, c.low, c.high)
		}
	}
	return nil
}
