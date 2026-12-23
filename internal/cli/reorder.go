package cli

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/ask-dipper/dipper/internal/broker"
	"github.com/ask-dipper/dipper/internal/reorder"
)

// proposeReorder sends the settings and any changes. As with other jobs, the
// owner's process does its own read and arithmetic.
func proposeReorder(ctx context.Context, j job, client *broker.Client, name, request, changesFile string, stdin io.Reader, stdout io.Writer) error {
	changes, err := loadChanges(changesFile, stdin)
	if err != nil {
		return err
	}
	saved, err := client.Propose(ctx, broker.Request{Job: name, Collection: j.collection, Reorder: j.reorder, Changes: changes, ID: request})
	if err != nil {
		return err
	}
	if len(saved) == 0 {
		_, err = fmt.Fprintf(stdout, "Nothing needs ordering now, so no proposal was saved.\nUse 'dipper run %s --preview' to see why.\n", name)
		return err
	}
	p := saved[0]
	if p.Decision != nil {
		_, err = fmt.Fprintf(stdout, "No new proposal: this is the same order as %s%s.\n", p.ID, alreadyDecided(p))
		return err
	}
	_, err = fmt.Fprintf(stdout, `Saved proposal %s: %s.
Nothing was ordered. Use 'dipper show %s' to see every line and why.
Only the store's owner can approve it, with 'dipper approve %s --records FOLDER'.
`, p.ID, orderSummary(*p.Order), p.ID, p.ID)
	return err
}

func loadChanges(file string, stdin io.Reader) (map[string]broker.Change, error) {
	if file == "" {
		return nil, nil
	}
	var raw []byte
	var err error
	if file == "-" {
		raw, err = io.ReadAll(io.LimitReader(stdin, maxChanges))
	} else {
		raw, err = os.ReadFile(file) //nolint:gosec // Whoever runs the command chooses the file.
	}
	if err != nil {
		return nil, err
	}
	var changes map[string]broker.Change
	if json.Unmarshal(raw, &changes, json.RejectUnknownMembers(true)) != nil {
		return nil, errors.New(`the changes must be JSON such as {"SKU": {"quantity": 5, "why": "reason"}}`)
	}
	if len(changes) == 0 {
		return nil, nil // The same request as one without changes.
	}
	return changes, nil
}

const maxChanges = 1 << 16

func orderSummary(o broker.Order) string {
	units, products := 0, 0
	for _, line := range o.Lines {
		if line.Buy > 0 {
			units += line.Buy
			products++
		}
	}
	return fmt.Sprintf("order %d units of %d products for %s %s", units, products, reorder.Money(o.Total), o.Currency)
}

func showOrder(p broker.Proposal, decision string, stdout io.Writer) error {
	o := *p.Order
	result := "no order file has been written"
	if p.Outcome != nil {
		result = fmt.Sprintf("%s %s: %s", p.Outcome.Result, p.Outcome.Checked.Format(time.RFC3339), p.Outcome.Evidence)
	} else if p.Attempt != nil {
		result = "interrupted " + p.Attempt.Started.Format(time.RFC3339) + "; run 'dipper apply' again to finish"
	}
	var out strings.Builder
	fmt.Fprintf(&out, `Proposal:   %s
Change:     %s
Budget:     %s %s
Collection: %s
Store:      %s
Proposed:   %s by %s
Decision:   %s
Outcome:    %s
Read:       %s to %s, complete
Sales:      %d whole days, %s to %s in %s
Rule:       job %q with min_history_days %d, delivery_days %d, cover_days %d
`, p.ID, orderSummary(o), reorder.Money(o.Budget), o.Currency, describe(p.Collection), p.Source,
		p.Proposed.Format(time.RFC3339), who(p.Proposer), decision, result,
		p.Started.Format(time.RFC3339), p.Finished.Format(time.RFC3339),
		o.Until.Sub(o.From), o.From, o.Until.Add(-1), o.Zone,
		p.Job, o.Settings.MinHistoryDays, o.Settings.DeliveryDays, o.Settings.CoverDays)
	if p.Request != "" {
		fmt.Fprintf(&out, "Request:    %q\n", p.Request)
	}
	out.WriteString("\nLines:\n")
	changed := false
	for _, line := range o.Lines {
		fmt.Fprintf(&out, "  %s SKU %q: %d\n", describe(line.Product), line.SKU, line.Buy)
		if line.Why != "" {
			changed = true
			fmt.Fprintf(&out, "    ! %s chose %d instead of %d: %q\n", p.Proposer.Name, line.Buy, line.Quantity, line.Why)
		}
		writeSuggestion(&out, line.Suggestion)
		if line.Buy > 0 {
			fmt.Fprintf(&out, "    - %d at %s each is %s %s\n", line.Buy, reorder.Money(*line.UnitCost), reorder.Money(line.Buy**line.UnitCost), o.Currency)
		}
	}
	out.WriteString("\nLines marked ? are doubts that the arithmetic ignores.")
	if changed {
		out.WriteString(" Lines marked ! are the proposer's own choice, and Dipper has not checked the reason.")
	}
	out.WriteString("\nThe store was not read again to show this.\n")
	_, err := io.WriteString(stdout, out.String())
	return err
}

func writeSuggestion(out *strings.Builder, s reorder.Suggestion) {
	if s.Variant.Title != "Default Title" { // Shopify's name for having no variants.
		fmt.Fprintf(out, "    - variant %s\n", describe(s.Variant))
	}
	for _, reason := range s.Reasons {
		fmt.Fprintf(out, "    - %s\n", reason)
	}
	for _, doubt := range s.Doubts {
		fmt.Fprintf(out, "    ? %s\n", doubt)
	}
}

func previewReorder(ctx context.Context, j job, client *broker.Client, stdout io.Writer) error {
	sales, err := client.Sales(ctx, j.reorder.SalesDays)
	if err != nil {
		return err
	}
	if sales.Collection.ID != j.collection {
		return fmt.Errorf("%s: field %q is not the collection its owner allowed, %s", j.file, reorderField, sales.Collection.ID)
	}
	suggestions, err := reorder.Suggest(*j.reorder, sales)
	if err != nil {
		return err
	}

	var order, skip strings.Builder
	ordered, total, unpriced := 0, 0, 0
	for _, s := range suggestions {
		out := &skip
		title := fmt.Sprintf("%s SKU %q", describe(s.Product), s.SKU)
		if s.Quantity > 0 {
			out = &order
			ordered++
			title += fmt.Sprintf(": %d", s.Quantity)
			if s.UnitCost == nil {
				unpriced++
			} else {
				total += s.Quantity * *s.UnitCost
			}
		}
		fmt.Fprintf(out, "  %s\n", title)
		writeSuggestion(out, s)
		if s.Quantity > 0 {
			if s.UnitCost == nil {
				out.WriteString("    ? the store has no cost for it, so the total leaves it out\n")
			} else {
				fmt.Fprintf(out, "    - %d at %s each is %s %s\n", s.Quantity, reorder.Money(*s.UnitCost), reorder.Money(s.Quantity**s.UnitCost), sales.Currency)
			}
		}
	}
	var out strings.Builder
	header(&out, sales.Snapshot)
	salesHeader(&out, sales)
	fmt.Fprintf(&out, "Rule:       %s\n", j.file)
	fmt.Fprintf(&out, "\nWould order: %d\n%s", ordered, order.String())
	fmt.Fprintf(&out, "\nWould not order: %d\n%s", len(suggestions)-ordered, skip.String())
	fmt.Fprintf(&out, "\nTotal: %s %s", reorder.Money(total), sales.Currency)
	if unpriced > 0 {
		fmt.Fprintf(&out, ", plus %d with no known cost", unpriced)
	}
	if len(j.notes) > 0 {
		out.WriteString("\n\nThe owner's notes, which the arithmetic ignores too:\n")
		for _, note := range j.notes {
			fmt.Fprintf(&out, "  - %s\n", note)
		}
	}
	out.WriteString("\nLines marked ? are doubts that the arithmetic ignores.\nThis is a preview. Nothing was ordered.\n")
	_, err = io.WriteString(stdout, out.String())
	return err
}
