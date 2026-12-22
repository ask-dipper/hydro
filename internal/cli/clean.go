package cli

import (
	"strings"
	"unicode"
)

// clean makes outside text safe to show on one line. Scripts and platforms
// could otherwise use invisible characters to rewrite what's on the screen, so
// that someone approves a different change from the one they see.
func clean(s string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case unicode.IsSpace(r):
			return ' '
		case unicode.IsPrint(r):
			return r
		default:
			return unicode.ReplacementChar
		}
	}, s)
}

// cleanLines is clean for messages that may span several lines.
func cleanLines(s string) string {
	lines := strings.Split(s, "\n")
	for i := range lines {
		lines[i] = clean(lines[i])
	}
	return strings.Join(lines, "\n")
}
