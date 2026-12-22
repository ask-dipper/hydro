package cli

import (
	"strconv"
	"strings"

	"github.com/ask-dipper/dipper/internal/item"
)

// clean makes outside text safe to show on one line. Scripts and platforms
// could otherwise use invisible characters to rewrite what's on the screen, so
// that someone approves a different change from the one they see.
func clean(s string) string {
	if strings.IndexFunc(s, item.Invisible) < 0 {
		return s
	}
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range s {
		switch {
		case item.Invisible(r):
			quoted := strconv.QuoteToASCII(string(r))
			b.WriteString(quoted[1 : len(quoted)-1])
		case r == '"' || r == '\\':
			b.WriteByte('\\')
			b.WriteRune(r)
		default:
			b.WriteRune(r)
		}
	}
	b.WriteByte('"')
	return b.String()
}

// cleanLines is clean for messages that may span several lines.
func cleanLines(s string) string {
	lines := strings.Split(s, "\n")
	for i := range lines {
		lines[i] = clean(lines[i])
	}
	return strings.Join(lines, "\n")
}
