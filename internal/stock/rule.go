package stock

import "fmt"

// Rule is the owner's definition of sold out.
type Rule struct {
	// MaxAvailable is the highest count, for any variant at any location, that
	// still means sold out.
	MaxAvailable int `json:"max_available"`
	// KeepPreorders keeps a product that still accepts orders.
	KeepPreorders bool `json:"keep_preorders"`
}

// Judge reports whether a product is sold out, and why. A missing count always
// means no, whatever the rule says.
func (r Rule) Judge(p Product) (soldOut bool, reasons []string) {
	var missing, available, preorder []string
	counts := 0
	for _, v := range p.Variants {
		if len(v.Counts) == 0 {
			missing = append(missing, fmt.Sprintf("variant %q has no stock count at any location", v.Title))
		}
		for _, c := range v.Counts {
			counts++
			switch {
			case c.Available == nil:
				missing = append(missing, fmt.Sprintf("variant %q has no stock count at %q", v.Title, c.Location.Title))
			case *c.Available > r.MaxAvailable:
				available = append(available, fmt.Sprintf("variant %q has %d available at %q", v.Title, *c.Available, c.Location.Title))
			}
		}
		if v.Preorder && r.KeepPreorders {
			preorder = append(preorder, fmt.Sprintf("variant %q still accepts orders when none is available", v.Title))
		}
	}
	if len(p.Variants) == 0 {
		missing = append(missing, "the store listed no variants, so there is nothing to count")
	}
	for _, found := range [][]string{missing, available, preorder} {
		if len(found) > 1 {
			found = []string{fmt.Sprintf("%s (and %d more like this)", found[0], len(found)-1)}
		}
		reasons = append(reasons, found...)
	}
	if len(reasons) > 0 {
		return false, reasons
	}
	reasons = []string{fmt.Sprintf("all %d counts are %d or less (variants: %d)", counts, r.MaxAvailable, len(p.Variants))}
	if r.KeepPreorders {
		reasons = append(reasons, "no variant accepts orders when none is available")
	}
	return true, reasons
}
