package item

import (
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// Invisible includes fillers that are printable but have no visible glyph.
func Invisible(r rune) bool {
	return !unicode.IsPrint(r) || unicode.Is(unicode.Other_Default_Ignorable_Code_Point, r) ||
		unicode.Is(unicode.Variation_Selector, r) || r == '\u3164' || r == '\uffa0' || r == '\u115f' || r == '\u1160'
}

// Identity is for comparisons only. Keep the original for display and writing.
func Identity(s string) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return ' '
		}
		if Invisible(r) {
			return -1
		}
		return r
	}, s)
	return strings.Join(strings.Fields(norm.NFKC.String(s)), " ")
}
