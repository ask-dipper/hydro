package cli

import (
	"context"
	"fmt"
	"io"
	"strings"

	"github.com/ask-dipper/dipper/internal/broker"
	"github.com/ask-dipper/dipper/internal/reorder"
)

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
		if s.Variant.Title != "Default Title" { // Shopify's name for having no variants.
			fmt.Fprintf(out, "    - variant %s\n", describe(s.Variant))
		}
		for _, reason := range s.Reasons {
			fmt.Fprintf(out, "    - %s\n", reason)
		}
		if s.Quantity > 0 {
			if s.UnitCost == nil {
				out.WriteString("    ? the store has no cost for it, so the total leaves it out\n")
			} else {
				fmt.Fprintf(out, "    - %d at %s each is %s %s\n", s.Quantity, reorder.Money(*s.UnitCost), reorder.Money(s.Quantity**s.UnitCost), sales.Currency)
			}
		}
		for _, doubt := range s.Doubts {
			fmt.Fprintf(out, "    ? %s\n", doubt)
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
	out.WriteString("\nLines marked ? are doubts that the arithmetic ignores.\nThis is a preview. Nothing was ordered.\n")
	_, err = io.WriteString(stdout, out.String())
	return err
}
