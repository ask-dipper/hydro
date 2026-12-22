// Package limits decides whether a budget change is allowed.
package limits

import (
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/ask-dipper/dipper/internal/ads"
)

// Percent is a percentage in hundredths, so 20% is 2000.
type Percent int64

// UnmarshalText reads a percentage such as 20% or 12.5%.
func (p *Percent) UnmarshalText(b []byte) error {
	number, ok := strings.CutSuffix(strings.TrimSpace(string(b)), "%")
	v, err := strconv.ParseFloat(number, 64)
	hundredths := math.Round(v * 100)
	if !ok || err != nil || !(v >= 0 && v <= 1000) || math.Abs(v*100-hundredths) > 1e-6 {
		return fmt.Errorf("%q should be a percentage from 0%% to 1000%%, such as 20%%", b)
	}
	*p = Percent(hundredths)
	return nil
}

func (p Percent) String() string {
	return strconv.FormatFloat(float64(p)/100, 'f', -1, 64) + "%"
}

// Pattern matches campaign names, ignoring case. * stands for any text.
type Pattern struct {
	text string
	re   *regexp.Regexp
}

// UnmarshalText reads a pattern such as "Brand *".
func (p *Pattern) UnmarshalText(b []byte) error {
	text := strings.TrimSpace(string(b))
	if text == "" {
		return fmt.Errorf("a campaign name can't be empty")
	}
	re, err := regexp.Compile("(?is)^" + strings.ReplaceAll(regexp.QuoteMeta(text), `\*`, ".*") + "$")
	if err != nil {
		return err
	}
	*p = Pattern{text, re}
	return nil
}

// Limits restrict budget changes. The zero value allows everything.
type Limits struct {
	MaxChange *Percent  `yaml:"max_change"`
	Never     []Pattern `yaml:"never"`
}

// Stricter combines two sets of limits, keeping the tighter of each.
func (l Limits) Stricter(other Limits) Limits {
	l.Never = slices.Concat(l.Never, other.Never)
	if l.MaxChange == nil || (other.MaxChange != nil && *other.MaxChange < *l.MaxChange) {
		l.MaxChange = other.MaxChange
	}
	return l
}

// Check says why a change breaks these limits, or returns "" if it doesn't.
func (l Limits) Check(campaign string, from, to ads.Money) string {
	for _, p := range l.Never {
		if p.re.MatchString(strings.TrimSpace(campaign)) {
			return fmt.Sprintf("%q campaigns are never changed", p.text)
		}
	}
	if l.MaxChange == nil {
		return ""
	}
	change, word := int64(to-from), "more"
	if change < 0 {
		change, word = -change, "less"
	}
	// Whole numbers, so a change of exactly the limit is allowed.
	if change*10000 <= int64(from)*int64(*l.MaxChange) {
		return ""
	}
	// Round up, so a change just over the limit never looks equal to it.
	percent := Percent((change*10000 + int64(from) - 1) / int64(from))
	return fmt.Sprintf("that is %s %s, and the limit is %s", percent, word, *l.MaxChange)
}
