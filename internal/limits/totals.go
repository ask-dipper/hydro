package limits

import (
	"fmt"
	"maps"
	"math/big"
	"slices"
	"strings"
	"time"

	"github.com/ask-dipper/dipper/internal/item"
)

// Total caps the sum of a resulting field across changes in a rolling window.
type Total struct {
	Amount *Number `yaml:"amount"`
	Days   *Number `yaml:"days"`
}

// ValidateTotals rejects partial rules instead of treating them as no cap.
func (l Limits) ValidateTotals() error {
	for _, name := range slices.Sorted(maps.Keys(l)) {
		t := l[name].MaxTotal
		if t == nil {
			continue
		}
		if t.Amount == nil || t.Amount.rat.Sign() < 0 || t.Days == nil || !digits.MatchString(t.Days.text) || t.Days.rat.Sign() <= 0 || t.Days.rat.Cmp(big.NewRat(36500, 1)) > 0 {
			return fmt.Errorf("%s: max_total needs a nonnegative amount and whole days from 1 to 36500", name)
		}
	}
	return nil
}

// Shared returns only the rules that cover every action on this destination.
func (l Limits) Shared() Limits {
	totals := Limits{}
	for field, f := range l {
		if f.MaxTotal != nil {
			totals[field] = Field{MaxTotal: f.MaxTotal}
		}
	}
	return totals
}

func (f Field) totals() []Total {
	all := slices.Clone(f.maxTotals)
	if f.MaxTotal != nil {
		all = append(all, *f.MaxTotal)
	}
	return all
}

// Totals keeps the tightest cap for each distinct field and window. Limits
// on different windows must all pass, even if their amounts look similar.
type Totals []window

type window struct {
	field  string
	days   int
	amount Number
}

// Totals compiles validated settings in stable order.
func (l Limits) Totals() Totals {
	var windows Totals
	for _, field := range slices.Sorted(maps.Keys(l)) {
		caps := map[int]Number{}
		for _, rule := range l[field].totals() {
			days := int(rule.Days.rat.Num().Int64())
			if current, ok := caps[days]; !ok || rule.Amount.rat.Cmp(current.rat) < 0 {
				caps[days] = *rule.Amount
			}
		}
		for _, days := range slices.Sorted(maps.Keys(caps)) {
			windows = append(windows, window{field, days, caps[days]})
		}
	}
	return windows
}

func (w window) cutoff(at time.Time) time.Time {
	return at.Add(-time.Duration(w.days) * 24 * time.Hour)
}

// Since is the earliest time any window could count.
func (t Totals) Since(at time.Time) time.Time {
	first := at
	for _, w := range t {
		if start := w.cutoff(at); start.Before(first) {
			first = start
		}
	}
	return first
}

// Usage is the running total for each rule. Build it once for a set of
// suggestions and again in the transaction that records approval.
type Usage []used

type used struct {
	window
	cutoff  time.Time
	sum     *big.Rat
	unknown int64
}

// At opens the rolling windows at the given approval time.
func (t Totals) At(at time.Time) Usage {
	var u Usage
	for _, w := range t {
		u = append(u, used{window: w, cutoff: w.cutoff(at), sum: new(big.Rat)})
	}
	return u
}

// Count adds a prior approval once. A missing or negative value must never
// produce extra room. An unresolved attempt counts until checked.
func (u Usage) Count(id int64, approvedAt time.Time, unresolved bool, after item.Item) {
	for i := range u {
		entry := &u[i]
		if !unresolved && !approvedAt.After(entry.cutoff) {
			continue
		}
		amount, ok := item.Number(after[entry.field])
		if !ok || amount.Sign() < 0 {
			entry.unknown = id
			continue
		}
		entry.sum.Add(entry.sum, amount)
	}
}

// Check reports the projected total as well as any refusal. Other waiting
// proposals do not use capacity and are checked afresh before being made.
func (u Usage) Check(after item.Item) (lines, problems []string) {
	for _, v := range u {
		unit := "days"
		if v.days == 1 {
			unit = "day"
		}
		label := fmt.Sprintf("%s over %d %s", item.Label(v.field), v.days, unit)
		n, ok := item.Number(after[v.field])
		switch {
		case !ok || n.Sign() < 0:
			problems = append(problems, label+" needs a known, nonnegative number")
		case v.unknown != 0:
			problems = append(problems, fmt.Sprintf("can't verify %s because the amount for #%d is unknown or negative", label, v.unknown))
		default:
			projected := new(big.Rat).Add(v.sum, n)
			lines = append(lines, fmt.Sprintf("At suggestion, %s: %s + %s = %s (limit %s)", label, decimal(v.sum), decimal(n), decimal(projected), v.amount.text))
			if projected.Cmp(v.amount.rat) > 0 {
				problems = append(problems, fmt.Sprintf("%s would total %s, and the limit is %s (%s already committed)", label, decimal(projected), v.amount.text, decimal(v.sum)))
			}
		}
	}
	return lines, problems
}

// Item numbers have at most nine decimal places, so sums are exact here.
func decimal(n *big.Rat) string {
	return strings.TrimSuffix(strings.TrimRight(n.FloatString(9), "0"), ".")
}
