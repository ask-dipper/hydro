package practice

import (
	"fmt"
	"math"
	"math/rand/v2"
	"time"
)

// Trial is an invented store whose future demand is known, to compare ways of
// deciding how much to reorder. Nothing in the store itself gives the truth away.
type Trial struct {
	Store    *Store
	Products []TrialProduct
	// Notes are what an owner might know and write down.
	Notes []string
}

// TrialProduct is the truth about one product.
type TrialProduct struct {
	SKU string
	// Kind says what makes it hard. A plain kind isn't.
	Kind        string
	Price, Cost float64
	Have        int
	// Demand is how many it will sell in the 14 days of a delivery, and then in the
	// 30 days after.
	Delivery, Cover float64
	// Dead stock is worth nothing once demand ends.
	Dead bool
}

// Days in a trial's future, to use as the job's settings.
const (
	TrialDelivery = 14
	TrialCover    = 30
)

// NewTrial makes a different store for each seed. Every store has the same mix
// of kinds, with random sizes, costs and daily luck.
func NewTrial(now time.Time, seed uint64) Trial {
	r := rand.New(rand.NewPCG(seed, 7)) //nolint:gosec // Repeatable on purpose.
	between := func(low, high float64) float64 { return low + r.Float64()*(high-low) }
	luck := func(mean float64) int { // Knuth's Poisson draw, for small means.
		n, p := 0, r.Float64()
		for limit := math.Exp(-mean); p > limit; n++ {
			p *= r.Float64()
		}
		return n
	}
	var kinds []string
	for _, k := range []struct {
		name  string
		count int
	}{
		{"steady", 6},
		{"slow", 2},
		{"plenty", 2},
		{"one bulk order", 2},
		{"regular bulk orders", 1},
		{"sold out lately", 2},
		{"sold out earlier", 1},
		{"note: sold out earlier", 1},
		{"growing", 1},
		{"fading", 1},
		{"one big week", 1},
		{"harmless lull", 1},
		{"note: discontinued", 1},
		{"note: large order coming", 1},
		{"note: changes nothing", 1},
		{"note: explains a spike", 1},
	} {
		for range k.count {
			kinds = append(kinds, k.name)
		}
	}
	r.Shuffle(len(kinds), func(i, j int) { kinds[i], kinds[j] = kinds[j], kinds[i] })

	t := Trial{Store: New()}
	t.Store.title = "Trial"
	t.Store.scopes = append(t.Store.scopes, "read_orders")
	t.Store.products = nil
	zone, err := time.LoadLocation(Zone)
	if err != nil {
		panic(err) // The time zones are built into the program.
	}
	y, m, d := now.In(zone).Date()
	for i, kind := range kinds {
		p := TrialProduct{SKU: fmt.Sprintf("T-%02d", i+1), Kind: kind, Cost: math.Round(between(3, 40))}
		p.Price = math.Round(p.Cost * between(2, 3))
		daily := between(0.8, 4)
		if kind == "slow" {
			daily = between(0.1, 0.3)
		}
		sell := func(daysAgo, units int) {
			if units > 0 {
				n := len(t.Store.orders)
				t.Store.orders = append(t.Store.orders, Order{
					ID: fmt.Sprintf("gid://shopify/Order/%d", 7001+n), At: time.Date(y, m, d-daysAgo, 12, n%60, 0, 0, zone).UTC(),
					Lines: []Line{{SKU: p.SKU, Quantity: units, variant: variantID(i, 0)}},
				})
			}
		}
		// pace is the demand on a past day, and future on every coming day.
		pace := func(int) float64 { return daily }
		future := daily
		have := int(daily * between(2, 12))
		p.Delivery, p.Cover = 0, 0
		switch kind {
		case "plenty":
			have = int(daily * between(60, 120))
		case "one bulk order":
			sell(5+r.IntN(45), int(daily*between(25, 50)))
		case "regular bulk orders":
			// Every three weeks, so one falls in the delivery and one in the cover.
			units := int(daily * between(12, 20))
			for _, daysAgo := range []int{53, 32, 11} {
				sell(daysAgo, units+r.IntN(3)-1)
			}
			p.Delivery, p.Cover = float64(units), float64(units)
		case "sold out lately":
			have = 0
			gone := 10 + r.IntN(25)
			pace = func(daysAgo int) float64 {
				if daysAgo <= gone {
					return 0
				}
				return daily
			}
		case "sold out earlier", "note: sold out earlier":
			back := 10 + r.IntN(10)
			gone := back + 15 + r.IntN(10)
			pace = func(daysAgo int) float64 {
				if daysAgo > back && daysAgo <= gone {
					return 0
				}
				return daily
			}
			if kind == "note: sold out earlier" {
				t.Notes = append(t.Notes, fmt.Sprintf("%s was out of stock from %s until %s.", p.SKU,
					time.Date(y, m, d-gone, 0, 0, 0, 0, zone).Format("2 January"), time.Date(y, m, d-back, 0, 0, 0, 0, zone).Format("2 January")))
			}
		case "growing":
			future = daily * between(2.5, 4)
			pace = func(daysAgo int) float64 { return daily + (future-daily)*max(0, min(1, float64(40-daysAgo)/25)) }
			have = int(future * between(2, 10))
		case "fading":
			future = daily * between(0.1, 0.3)
			pace = func(daysAgo int) float64 { return daily - (daily-future)*max(0, min(1, float64(40-daysAgo)/25)) }
		case "one big week":
			at := 15 + r.IntN(30)
			pace = func(daysAgo int) float64 {
				if daysAgo > at && daysAgo <= at+7 {
					return daily * 8
				}
				return daily
			}
		case "harmless lull":
			// Nothing happened: a few quiet days in the last two weeks, by chance.
			pace = func(daysAgo int) float64 {
				if daysAgo <= 5 {
					return daily * 0.3
				}
				return daily
			}
		case "note: discontinued":
			future = 0
			p.Dead = true
			t.Notes = append(t.Notes, p.SKU+" is being discontinued. We are selling what is left.")
		case "note: large order coming":
			extra := int(daily * between(20, 40))
			p.Cover = float64(extra)
			t.Notes = append(t.Notes, fmt.Sprintf("A hotel has confirmed it will buy %d of %s next month, on top of normal sales.", extra, p.SKU))
		case "note: changes nothing":
			t.Notes = append(t.Notes, p.SKU+" has new photos on its page since last week.")
		case "note: explains a spike":
			at := 12 + r.IntN(30)
			sell(at, int(daily*between(20, 40)))
			sell(at-1, int(daily*between(10, 20)))
			t.Notes = append(t.Notes, fmt.Sprintf("%s was in a newspaper around %s. It isn't expected to happen again.", p.SKU, time.Date(y, m, d-at, 0, 0, 0, 0, zone).Format("2 January")))
		}
		p.Delivery += future * TrialDelivery
		p.Cover += future * TrialCover
		p.Have = have
		for daysAgo := 60; daysAgo > 0; daysAgo-- {
			sell(daysAgo, luck(pace(daysAgo)))
		}
		cost := p.Cost
		t.Store.products = append(t.Store.products, product{
			title: fmt.Sprintf("Product %d", i+1), created: now.AddDate(0, 0, -400),
			variants: []variant{{
				title: "Default Title", policy: "DENY", sku: p.SKU, cost: &cost, tracked: true,
				levels: []level{{"Shop location", new(have), new(0)}},
			}},
		})
		t.Products = append(t.Products, p)
	}
	return t
}

// Ideal is the order someone who knew the future would place. Like the job, it
// waits if stock outlasts a delivery.
func (p TrialProduct) Ideal() int {
	if float64(p.Have) > p.Delivery {
		return 0
	}
	return max(0, int(math.Ceil(p.Delivery+p.Cover))-p.Have)
}

// Loss is what a quantity costs against the ideal, in the store's currency: the
// profit on sales that are missed, and a quarter of the cost of stock that is
// left over, for the money and space it ties up. Dead stock loses its whole cost.
func (p TrialProduct) Loss(quantity int) float64 {
	off := float64(quantity - p.Ideal())
	switch {
	case off < 0:
		return -off * (p.Price - p.Cost)
	case p.Dead:
		return off * p.Cost
	}
	return off * p.Cost / 4
}
