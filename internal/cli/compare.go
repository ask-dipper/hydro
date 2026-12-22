package cli

import (
	"context"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"

	"golang.org/x/text/unicode/norm"

	"github.com/ask-dipper/dipper/internal/dataset"
	"github.com/ask-dipper/dipper/internal/item"
)

func (e Env) compare(ctx context.Context, args []string) int {
	const usage = "Use dipper data <name> --compare <older version> <newer version> [--values]"
	details := len(args) == 5 && args[4] == "--values"
	if !details && len(args) != 4 {
		return e.misused(usage)
	}
	older, ok1 := number(args[2:])
	newer, ok2 := number(args[3:])
	if !ok1 || !ok2 || older >= newer {
		return e.misused(usage)
	}
	pair, err := e.readVersions(ctx, args[0], newer, older)
	if err != nil {
		return e.result(err)
	}
	a, b := pair[1], pair[0]
	result, err := dataset.Compare(a, b, details)
	if err != nil {
		return e.result(err)
	}
	lines, err := changes(result.Details, older, newer)
	if err != nil {
		return e.result(err)
	}
	e.printf("%s: version %d → version %d\n", a.Sync, older, newer)
	for _, version := range []dataset.Info{a.Info, b.Info} {
		unit := "records"
		if version.Rows == 1 {
			unit = "record"
		}
		e.printf("  Version %d: %d %s, refreshed %s", version.Version, version.Rows, unit, displayTime(version.ObservedAt.Format(time.RFC3339)))
		if version.From != "" {
			e.printf(", %s to %s (end excluded, %s)", version.From, version.To, version.TimeZone)
		}
		e.printf("\n")
	}
	if a.From != b.From || a.To != b.To {
		e.printf("The periods differ. A record on just one side can be due to the dates covered.\n")
	}
	e.printf("%d changed, %d unchanged. Only in version %d: %d. Only in version %d: %d.\n", result.Changed, result.Unchanged, older, result.OnlyBefore, newer, result.OnlyAfter)
	if !details && result.Changed+result.OnlyBefore+result.OnlyAfter > 0 {
		e.printf("Use --values to see identifiers and changed fields.\n")
	}
	for _, line := range lines {
		_, _ = fmt.Fprint(e.Stdout, line)
	}
	return 0
}

var plainField = regexp.MustCompile(`^[A-Za-z0-9_]+$`)

func changes(details []dataset.Difference, older, newer int64) ([]string, error) {
	var lines []string
	for _, d := range details {
		key, err := item.Encode(d.Key)
		if err != nil {
			return nil, err
		}
		label := comparisonText(string(key), false)
		var b strings.Builder
		switch {
		case d.Before == nil:
			fmt.Fprintf(&b, "Only in version %d: %s\n", newer, label)
		case d.After == nil:
			fmt.Fprintf(&b, "Only in version %d: %s\n", older, label)
		default:
			fmt.Fprintf(&b, "Changed: %s\n", label)
			for _, field := range slices.Sorted(maps.Keys(d.Before.With(d.After))) {
				from, err := comparedValue(d.Before, field)
				if err != nil {
					return nil, err
				}
				to, err := comparedValue(d.After, field)
				if err != nil {
					return nil, err
				}
				// Spell out visually identical Unicode changes on both sides.
				ascii := norm.NFKC.String(from) == norm.NFKC.String(to)
				from, to = comparisonText(from, ascii), comparisonText(to, ascii)
				// A field can itself contain a colon, line break or arrow.
				label := field
				if !plainField.MatchString(label) {
					label = strconv.QuoteToASCII(label)
				}
				fmt.Fprintf(&b, "  %s: %s → %s\n", label, from, to)
			}
		}
		lines = append(lines, b.String())
	}
	slices.Sort(lines)
	return lines, nil
}

func comparedValue(row item.Item, field string) (string, error) {
	v, ok := row[field]
	if !ok {
		return "(absent)", nil
	}
	encoded, err := item.Encode(v)
	return string(encoded), err
}

// Escape within JSON strings instead of quoting the whole record again.
// JSON has no non-ASCII punctuation, so these runes always occur in strings.
func comparisonText(encoded string, ascii bool) string {
	var out strings.Builder
	for _, r := range encoded {
		switch {
		case !item.Invisible(r) && (!ascii || r < 128):
			out.WriteRune(r)
		case r <= 0xffff:
			fmt.Fprintf(&out, "\\u%04x", r)
		default:
			first, second := utf16.EncodeRune(r)
			fmt.Fprintf(&out, "\\u%04x\\u%04x", first, second)
		}
	}
	return out.String()
}
