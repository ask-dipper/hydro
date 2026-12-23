package broker

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/csv"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/ask-dipper/dipper/internal/reorder"
	"github.com/ask-dipper/dipper/internal/stock"
)

// Change replaces the arithmetic's quantity for one variant, and says why.
type Change struct {
	Quantity int    `json:"quantity"`
	Why      string `json:"why"`
}

// Order is what a proposal would buy, and the evidence for it.
type Order struct {
	Settings reorder.Settings `json:"settings"`
	Currency string           `json:"currency"`
	Zone     string           `json:"time_zone"`
	From     stock.Day        `json:"from"`
	Until    stock.Day        `json:"until"`
	// Lines include products that a change left out, so a reviewer sees that too.
	Lines []OrderLine `json:"lines"`
	// Total and Budget are in hundredths of the currency.
	Total  int `json:"total"`
	Budget int `json:"budget"`
}

// OrderLine is a suggestion and how many would be bought.
type OrderLine struct {
	reorder.Suggestion
	Buy int `json:"buy"`
	// Why is the proposer's reason for not using the suggested quantity.
	Why string `json:"why,omitzero"`
}

const (
	maxQuantity = 1_000_000
	maxWhy      = 2_000
)

// ordering is what Dipper itself has ordered and may not have arrived, by
// variant. The store doesn't know about these.
func (r *Records) ordering(source string) ([]stock.Ordered, error) {
	all, err := r.proposals()
	if err != nil {
		return nil, err
	}
	var ordered []stock.Ordered
	for _, p := range all {
		if p.Order == nil || p.Source != source || p.Attempt == nil {
			continue
		}
		due := p.Attempt.Started.AddDate(0, 0, p.Order.Settings.DeliveryDays)
		for _, line := range p.Order.Lines {
			if line.Buy > 0 {
				ordered = append(ordered, stock.Ordered{Variant: line.Variant.ID, Quantity: line.Buy, Order: p.ID, Placed: p.Attempt.Started, Due: due})
			}
		}
	}
	return ordered, nil
}

// sales reads the store and adds what Dipper has ordered.
func (r *Records) sales(ctx context.Context, source Source, days int) (stock.Sales, error) {
	sales, err := source.Sales(ctx, days)
	if err != nil {
		return stock.Sales{}, err
	}
	sales.Ordered, err = r.ordering(sales.Source)
	return sales, err
}

// plan works out one order. It returns no proposal if there is nothing to buy.
func (r *Records) plan(ctx context.Context, source Source, caller Caller, req Request) ([]Proposal, error) {
	if r.budget == 0 {
		return nil, errors.New("the owner has not set a budget, so orders can only be previewed; they can start 'dipper serve' with --order-budget")
	}
	if err := req.Reorder.Check(); err != nil {
		return nil, err
	}
	sales, err := r.sales(ctx, source, req.Reorder.SalesDays)
	if err != nil {
		return nil, err
	}
	if sales.Collection.ID != req.Collection {
		return nil, fmt.Errorf("the job's collection is not the one its owner allowed, %s", sales.Collection.ID)
	}
	suggestions, err := reorder.Suggest(*req.Reorder, sales)
	if err != nil {
		return nil, err
	}
	lines, err := applyChanges(suggestions, req.Changes)
	if err != nil {
		return nil, err
	}
	order := Order{
		Settings: *req.Reorder, Currency: sales.Currency, Zone: sales.Zone, From: sales.From, Until: sales.Until,
		Lines: lines, Budget: r.budget,
	}
	buying := 0
	for _, line := range lines {
		if line.Buy == 0 {
			continue
		}
		buying++
		if line.UnitCost == nil {
			return nil, fmt.Errorf("the store has no cost for %q (%s), so the order can't be checked against the budget; add its cost in the store, or leave it out with a change to 0", line.Product.Title, name(line.Suggestion))
		}
		order.Total += line.Buy * *line.UnitCost
	}
	if order.Total > r.budget {
		return nil, fmt.Errorf("the order would cost %s %s, which is over the owner's budget of %s; change some quantities, or leave products out with a change to 0",
			reorder.Money(order.Total), order.Currency, reorder.Money(r.budget))
	}
	if buying == 0 {
		return []Proposal{}, nil
	}
	p := Proposal{
		ID: strings.ToLower(rand.Text()[:10]), Proposed: time.Now().UTC(), Proposer: caller, Request: req.ID,
		Job: req.Job, Source: sales.Source, Collection: sales.Collection, Order: &order,
		Started: sales.Started, Finished: sales.Finished,
	}
	all, err := r.proposals()
	if err != nil {
		return nil, err
	}
	for _, earlier := range all {
		if earlier.Order != nil && earlier.settled() && earlier.Source == p.Source && earlier.Collection.ID == p.Collection.ID && sameOrder(*earlier.Order, order) {
			return []Proposal{earlier}, nil
		}
	}
	return []Proposal{p}, nil
}

// sameOrder means the same quantities for the same stock.
func sameOrder(a, b Order) bool {
	bought := func(o Order) map[string][2]int {
		all := map[string][2]int{}
		for _, line := range o.Lines {
			if line.Buy > 0 {
				all[line.Variant.ID] = [2]int{line.Buy, line.Have}
			}
		}
		return all
	}
	return reflect.DeepEqual(bought(a), bought(b))
}

// name is how a change refers to a variant.
func name(s reorder.Suggestion) string {
	if s.SKU != "" {
		return s.SKU
	}
	return s.Variant.ID
}

func applyChanges(suggestions []reorder.Suggestion, changes map[string]Change) ([]OrderLine, error) {
	used := map[string]int{}
	var lines []OrderLine
	for _, s := range suggestions {
		line := OrderLine{Suggestion: s, Buy: s.Quantity}
		change, changed := changes[name(s)]
		if changed {
			used[name(s)]++
			line.Buy, line.Why = change.Quantity, change.Why
		}
		if changed || line.Buy > 0 {
			lines = append(lines, line)
		}
	}
	for _, sku := range slices.Sorted(maps.Keys(changes)) {
		c := changes[sku]
		switch {
		case used[sku] == 0:
			return nil, fmt.Errorf("a change names %q, which is not a SKU in this collection", sku)
		case used[sku] > 1:
			return nil, fmt.Errorf("a change names %q, but %d variants share that SKU", sku, used[sku])
		case c.Quantity < 0 || c.Quantity > maxQuantity:
			return nil, fmt.Errorf("the change to %q must be from 0 to %d", sku, maxQuantity)
		case strings.TrimSpace(c.Why) == "" || len(c.Why) > maxWhy:
			return nil, fmt.Errorf("the change to %q needs a reason of up to %d characters", sku, maxWhy)
		}
	}
	return lines, nil
}

func orderFile(id string) string { return id + ".order.csv" }

// writeOrder makes an approved order's file, once. Nothing is sent anywhere.
func (r *Records) writeOrder(ctx context.Context, source Source, p Proposal) (Proposal, error) {
	if p.Attempt == nil {
		if err := r.recheckOrder(ctx, source, p); err != nil {
			return Proposal{}, fmt.Errorf("no order was written: %w", err)
		}
		// From here the order counts as placed, even if this stops before the file
		// is written. Repeating the command then finishes it.
		p.Attempt = &Attempt{time.Now().UTC(), r.owner}
		if err := r.create(attemptFile(p.ID), p.Attempt); err != nil {
			return Proposal{}, fmt.Errorf("no order was written, because that could not be saved: %w", err)
		}
	}
	raw, err := p.Order.csv()
	if err != nil {
		return Proposal{}, err
	}
	if err := r.createRaw(orderFile(p.ID), raw); err != nil && !errors.Is(err, fs.ErrExist) {
		return Proposal{}, fmt.Errorf("the order file could not be written; run the same command to try again: %w", err)
	}
	return r.finish(p, Outcome{Written, time.Now().UTC(), "the order is in " + orderFile(p.ID) + ", in the records folder"})
}

// recheckOrder stops an order that something has overtaken since it was proposed.
func (r *Records) recheckOrder(ctx context.Context, source Source, p Proposal) error {
	if r.budget == 0 || p.Order.Total > r.budget {
		return fmt.Errorf("it costs %s %s, and the budget is now %s", reorder.Money(p.Order.Total), p.Order.Currency, reorder.Money(r.budget))
	}
	sales, err := r.sales(ctx, source, p.Order.Settings.SalesDays)
	if err != nil {
		return err
	}
	suggestions, err := reorder.Suggest(p.Order.Settings, sales)
	if err != nil {
		return err
	}
	for _, line := range p.Order.Lines {
		if line.Buy == 0 {
			continue
		}
		i := slices.IndexFunc(suggestions, func(s reorder.Suggestion) bool { return s.Variant.ID == line.Variant.ID })
		switch {
		case i < 0:
			return fmt.Errorf("%q is no longer in the collection", line.Product.Title)
		case !suggestions[i].Counted:
			return fmt.Errorf("the stock count for %q is now missing", line.Product.Title)
		case suggestions[i].Have > line.Have:
			return fmt.Errorf("there are now %d of %q in stock or on the way, against %d when this was proposed; run the job again for a new proposal", suggestions[i].Have, line.Product.Title, line.Have)
		case suggestions[i].UnitCost == nil || *suggestions[i].UnitCost != *line.UnitCost:
			return fmt.Errorf("the cost of %q has changed since this was proposed; run the job again for a new proposal", line.Product.Title)
		}
	}
	return nil
}

func (o Order) csv() ([]byte, error) {
	var out bytes.Buffer
	w := csv.NewWriter(&out)
	rows := [][]string{{"SKU", "Product", "Variant", "Quantity", "Unit cost", "Cost", "Currency"}}
	for _, line := range o.Lines {
		if line.Buy == 0 {
			continue
		}
		rows = append(rows, []string{
			cell(line.SKU), cell(line.Product.Title), cell(line.Variant.Title), strconv.Itoa(line.Buy),
			reorder.Money(*line.UnitCost), reorder.Money(line.Buy * *line.UnitCost), o.Currency,
		})
	}
	err := w.WriteAll(rows)
	return out.Bytes(), err
}

// cell stops a spreadsheet from running a title as a formula.
func cell(text string) string {
	if strings.ContainsAny(text[:min(1, len(text))], "=+-@\t\r") {
		return "'" + text
	}
	return text
}
