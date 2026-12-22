// Package limits decides whether a change is allowed, by checking the fields
// of what it would produce.
package limits

import (
	"fmt"
	"maps"
	"math/big"
	"slices"
	"strings"

	"github.com/ask-dipper/dipper/internal/item"
)

// Limits holds the limits on each field.
type Limits map[string]Field

// Field limits one field. Every limit that is set must be met.
type Field struct {
	Min       *Number   `yaml:"min"`
	Max       *Number   `yaml:"max"`
	MaxChange *Change   `yaml:"max_change"`
	MaxTotal  *Total    `yaml:"max_total"`
	Only      []Value   `yaml:"only"`
	Never     []Pattern `yaml:"never"`

	// maxChanges holds both sides' limits once combined, because an amount and
	// a percentage can't be compared until the number is known.
	maxChanges []Change
	maxTotals  []Total
}

// Stricter combines two sets of limits, keeping the tighter of each.
func Stricter(a, b Limits) Limits {
	both := maps.Clone(a)
	if both == nil {
		both = Limits{}
	}
	for name, theirs := range b {
		f := both[name]
		if f.Min == nil || (theirs.Min != nil && theirs.Min.rat.Cmp(f.Min.rat) > 0) {
			f.Min = theirs.Min
		}
		if f.Max == nil || (theirs.Max != nil && theirs.Max.rat.Cmp(f.Max.rat) < 0) {
			f.Max = theirs.Max
		}
		f.maxChanges = append(f.changes(), theirs.changes()...)
		f.MaxChange = nil
		f.maxTotals = append(f.totals(), theirs.totals()...)
		f.MaxTotal = nil
		if f.Only == nil {
			f.Only = theirs.Only
		} else if theirs.Only != nil {
			// Not nil even when empty, which means nothing is allowed.
			shared := []Value{}
			for _, t := range f.Only {
				if slices.Contains(theirs.Only, t) {
					shared = append(shared, t)
				}
			}
			f.Only = shared
		}
		f.Never = slices.Concat(f.Never, theirs.Never)
		both[name] = f
	}
	return both
}

// Check lists the ways a change breaks the limits. Before is nil if the change
// adds something new. A field that can't be checked counts as breaking them.
func (l Limits) Check(before, after item.Item) []string {
	var broken []string
	for _, name := range slices.Sorted(maps.Keys(l)) {
		broken = append(broken, l[name].check(item.Label(name), before[name], after[name])...)
	}
	return broken
}

func (f Field) check(label string, before, after any) (broken []string) {
	text, ok := item.Text(after)
	if !ok {
		return []string{fmt.Sprintf("%s has a limit, but its value isn't known", label)}
	}
	is := "would be"
	if before == after {
		is = "is"
	}
	for _, p := range f.Never {
		if p.matches(text) {
			broken = append(broken, fmt.Sprintf("%s matches %q, which is never allowed", label, p.text))
		}
	}
	if f.Only != nil && !slices.ContainsFunc(f.Only, func(v Value) bool { return v.matches(after) }) {
		broken = append(broken, fmt.Sprintf("%s %s %q, and the only values allowed are %v", label, is, text, f.Only))
	}
	if f.Min == nil && f.Max == nil && len(f.changes()) == 0 {
		return broken
	}

	to, ok := item.Number(after)
	if !ok {
		return append(broken, fmt.Sprintf("%s has a limit, but %q isn't a plain number", label, text))
	}
	if f.Min != nil && to.Cmp(f.Min.rat) < 0 {
		broken = append(broken, fmt.Sprintf("%s %s %s, and the least allowed is %s", label, is, text, f.Min.text))
	}
	if f.Max != nil && to.Cmp(f.Max.rat) > 0 {
		broken = append(broken, fmt.Sprintf("%s %s %s, and the most allowed is %s", label, is, text, f.Max.text))
	}
	if len(f.changes()) == 0 {
		return broken
	}
	from, ok := item.Number(before)
	if !ok {
		return append(broken, fmt.Sprintf("%s has a limit on how much it changes, but what it is now isn't known", label))
	}
	change := new(big.Rat).Sub(to, from)
	way := "up"
	if change.Sign() < 0 {
		way = "down"
	}
	change.Abs(change)
	if why := tightest(f.changes(), from, change); why != "" {
		broken = append(broken, fmt.Sprintf("%s would go %s by %s", label, way, why))
	}
	return broken
}

func (f Field) changes() []Change {
	if f.MaxChange != nil {
		return append(slices.Clone(f.maxChanges), *f.MaxChange)
	}
	return slices.Clone(f.maxChanges)
}

// tightest describes how a change breaks the smallest limit that applies, or
// returns "" if it doesn't break any.
func tightest(all []Change, from, change *big.Rat) string {
	size := new(big.Rat).Abs(from)
	var smallest *big.Rat
	var limit Change
	for _, c := range all {
		amount := c.rat
		if c.percent {
			amount = new(big.Rat).Mul(size, new(big.Rat).Quo(c.rat, big.NewRat(100, 1)))
		}
		// From 0, every percentage is the same amount, so go by the setting.
		if smallest == nil || amount.Cmp(smallest) < 0 || (amount.Cmp(smallest) == 0 && c.rat.Cmp(limit.rat) < 0) {
			smallest, limit = amount, c
		}
	}
	if change.Cmp(smallest) <= 0 {
		return ""
	}
	if !limit.percent {
		return fmt.Sprintf("%s, and the limit is %s", roundUp(change), limit.text)
	}
	if size.Sign() == 0 {
		return fmt.Sprintf("%s from 0, and the limit is %s of what it is now", roundUp(change), limit.text)
	}
	percent := new(big.Rat).Quo(change, size)
	return fmt.Sprintf("%s%%, and the limit is %s", roundUp(percent.Mul(percent, big.NewRat(100, 1))), limit.text)
}

// roundUp keeps two decimals, so a change just over a limit never looks equal.
func roundUp(r *big.Rat) string {
	hundredths := new(big.Rat).Mul(r, big.NewRat(100, 1))
	whole, rest := new(big.Int).QuoRem(hundredths.Num(), hundredths.Denom(), new(big.Int))
	if rest.Sign() > 0 {
		whole.Add(whole, big.NewInt(1))
	}
	s := new(big.Rat).SetFrac(whole, big.NewInt(100)).FloatString(2)
	return strings.TrimSuffix(strings.TrimRight(s, "0"), ".")
}
