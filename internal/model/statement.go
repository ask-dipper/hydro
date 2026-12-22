package model

import (
	"errors"
	"strings"
)

// singleSelect strips an optional terminator and trailing comments. Leave SQL
// semantics to SQLite; the wrapper and authorizer enforce read-only access.
func singleSelect(text string) (string, error) {
	bad := errors.New("use one SELECT of at most 64 KiB")
	if len(text) > 65536 || !validText(text) {
		return "", bad
	}
	end := -1
	for i := 0; i < len(text); i++ {
		switch {
		case strings.ContainsRune(" \t\r\n\f", rune(text[i])):
			continue
		case strings.HasPrefix(text[i:], "--"):
			for i < len(text) && text[i] != '\n' {
				i++
			}
		case strings.HasPrefix(text[i:], "/*"):
			n := strings.Index(text[i+2:], "*/")
			if n < 0 {
				return "", bad
			}
			i += n + 3
		case end >= 0:
			return "", bad
		case text[i] == ';':
			end = i
		case text[i] == '[':
			n := strings.IndexByte(text[i+1:], ']')
			if n < 0 {
				return "", bad
			}
			i += n + 1
		case text[i] == '\'' || text[i] == '"' || text[i] == '`':
			quote := text[i]
			for i++; i < len(text); i++ {
				if text[i] != quote {
					continue
				}
				if i+1 < len(text) && text[i+1] == quote {
					i++
					continue
				}
				break
			}
			if i == len(text) {
				return "", bad
			}
		}
	}
	if end >= 0 {
		text = text[:end]
	}
	text = strings.TrimSpace(text)
	if text == "" {
		return "", bad
	}
	return text, nil
}
