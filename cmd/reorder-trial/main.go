// Command reorder-trial compares ways of deciding how much to reorder, in an
// invented store whose future is known. See scripts/reorder-trial.sh.
package main

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"math"
	"net/http/httptest"
	"os"
	"strconv"
	"time"

	"github.com/ask-dipper/dipper/internal/broker"
	"github.com/ask-dipper/dipper/internal/practice"
	"github.com/ask-dipper/dipper/internal/reorder"
	"github.com/ask-dipper/dipper/internal/shopify"
	"github.com/ask-dipper/dipper/internal/stock"
)

const collection = "gid://shopify/Collection/1001"

var settings = reorder.Settings{SalesDays: 60, MinHistoryDays: 14, DeliveryDays: practice.TrialDelivery, CoverDays: practice.TrialCover}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "reorder-trial:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) < 2 || (args[0] != "job" && args[0] != "score") {
		return errors.New("usage: reorder-trial job SEED, or reorder-trial score SEED [PROPOSAL.json...]")
	}
	seed, err := strconv.ParseUint(args[1], 10, 64)
	if err != nil {
		return err
	}
	trial := practice.NewTrial(time.Now(), seed)
	if args[0] == "job" {
		raw, err := json.Marshal(map[string]any{
			"reorder_in_collection": collection, "sales_days": settings.SalesDays, "min_history_days": settings.MinHistoryDays,
			"delivery_days": settings.DeliveryDays, "cover_days": settings.CoverDays, "notes": trial.Notes,
		})
		if err != nil {
			return err
		}
		fmt.Printf("%s\n", raw)
		return nil
	}

	server := httptest.NewServer(trial.Store)
	defer server.Close()
	store, err := shopify.New(server.URL, collection, practice.Token, false)
	if err != nil {
		return err
	}
	sales, err := store.Sales(context.Background(), settings.SalesDays)
	if err != nil {
		return err
	}
	suggestions, err := reorder.Suggest(settings, sales)
	if err != nil {
		return err
	}
	plain, rules := map[string]int{}, map[string]int{}
	for _, s := range suggestions {
		plain[s.SKU] = s.Quantity
		rules[s.SKU] = byRules(s, sales)
	}
	report(seed, "maths", trial, plain)
	report(seed, "rules", trial, rules)
	for _, file := range args[2:] {
		raw, err := os.ReadFile(file) //nolint:gosec // Whoever runs the command chooses the file.
		if err != nil {
			return err
		}
		var p broker.Proposal
		if err := json.Unmarshal(raw, &p); err != nil {
			return err
		}
		if p.Order == nil {
			return fmt.Errorf("%s is not an order", file)
		}
		agent := map[string]int{}
		for _, line := range p.Order.Lines {
			agent[line.SKU] = line.Buy
		}
		report(seed, "agent", trial, agent)
	}
	return nil
}

// byRules is what more code could do without an agent: it acts on the doubts
// that the arithmetic only mentions. It can't read the owner's notes.
func byRules(s reorder.Suggestion, sales stock.Sales) int {
	const recent = 14
	perDay, biggest := map[stock.Day]int{}, stock.Sale{}
	for _, sale := range sales.Sales {
		if sale.Variant == s.Variant.ID {
			perDay[sale.Day] += sale.Sold - sale.Returned
			if sale.Sold > biggest.Sold {
				biggest = sale
			}
		}
	}
	sold, days, last, late := s.Sold, s.Days, sales.From, 0
	for day, n := range perDay {
		if n > 0 && last.Before(day) {
			last = day
		}
		if !day.Before(sales.Until.Add(-recent)) {
			late += n
		}
	}
	if days == 0 || sold <= 0 {
		return s.Quantity
	}
	quiet := sales.Until.Sub(last) - 1
	switch {
	case biggest.Sold*4 >= sold && biggest.Sold > 5: // One order was a quarter or more.
		sold -= biggest.Sold
	case s.Have <= 0 && sold*quiet >= 3*(days-quiet): // It sold out.
		days -= quiet
	case late*(days-recent) > 2*(sold-late)*recent, (sold-late)*recent > 2*late*(days-recent): // The pace changed.
		sold, days = late, recent
	}
	if s.Have*days > sold*settings.DeliveryDays {
		return 0
	}
	return max(0, (sold*(settings.DeliveryDays+settings.CoverDays)+days-1)/days-s.Have)
}

// report prints one line of JSON for each product.
func report(seed uint64, who string, trial practice.Trial, quantities map[string]int) {
	for _, p := range trial.Products {
		q := quantities[p.SKU]
		raw, err := json.Marshal(struct {
			Seed  uint64  `json:"seed"`
			Who   string  `json:"who"`
			SKU   string  `json:"sku"`
			Kind  string  `json:"kind"`
			Ideal int     `json:"ideal"`
			Buy   int     `json:"buy"`
			Loss  float64 `json:"loss"`
		}{seed, who, p.SKU, p.Kind, p.Ideal(), q, math.Round(p.Loss(q))})
		if err != nil {
			panic(err) // Every field is plain.
		}
		fmt.Printf("%s\n", raw)
	}
}
