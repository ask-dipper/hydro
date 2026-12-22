// Package item describes the things a business keeps track of. Dipper doesn't
// know what they are, only that each has something to tell it apart and
// some fields.
package item

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math/big"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Item is one thing, by field. Simple values are string, bool or json.Number.
type Item map[string]any

// Decode reads JSON, keeping numbers exactly as written.
func Decode(b []byte, into any) error {
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	if err := dec.Decode(into); err != nil {
		return err
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return fmt.Errorf("expected nothing after the JSON")
	}
	return nil
}

// Encode writes a value as JSON on one line.
func Encode(v any) ([]byte, error) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	err := enc.Encode(v)
	return bytes.TrimSpace(b.Bytes()), err
}

// With returns a copy of the item with some fields changed.
func (i Item) With(changes Item) Item {
	after := maps.Clone(i)
	if after == nil {
		after = Item{}
	}
	maps.Copy(after, changes)
	return after
}

// Text returns a simple value as text. It is false for lists, objects and null.
func Text(v any) (string, bool) {
	switch v := v.(type) {
	case string:
		return v, true
	case bool:
		return strconv.FormatBool(v), true
	case json.Number:
		return v.String(), true
	}
	return "", false
}

// Long numbers and exponents are refused, because working with them exactly
// could take forever.
var plain = regexp.MustCompile(`^-?(?:0|[1-9][0-9]{0,14})(\.[0-9]{1,9})?$`)

// Number returns a value as an exact number, if it's a plain one.
func Number(v any) (*big.Rat, bool) {
	n, ok := v.(json.Number)
	if !ok {
		return nil, false
	}
	return ParseNumber(n.String())
}

// ParseNumber reads a plain number such as 115 or 115.50.
func ParseNumber(s string) (*big.Rat, bool) {
	if !plain.MatchString(s) {
		return nil, false
	}
	return new(big.Rat).SetString(s)
}

// Usable says whether a script may set a field to this value.
func Usable(v any) bool {
	if v == nil {
		return true // clears the field
	}
	if _, isNumber := v.(json.Number); isNumber {
		_, ok := Number(v)
		return ok
	}
	_, ok := Text(v)
	return ok
}

// ColumnValue accepts the same exact JSON values for a saved field or
// a calculation. Never turn a missing field, null or a fraction into zero.
func ColumnValue(row Item, field, kind string) (any, bool) {
	v, ok := row[field]
	if !ok {
		return nil, false
	}
	base, nullable := strings.CutSuffix(kind, "?")
	if v == nil {
		return nil, nullable
	}
	switch base {
	case "text":
		text, ok := v.(string)
		return text, ok && utf8.ValidString(text) && !strings.ContainsRune(text, 0)
	case "boolean":
		b, ok := v.(bool)
		return b, ok
	case "integer":
		if n, ok := v.(json.Number); ok {
			i, err := n.Int64()
			return i, err == nil
		}
	}
	return nil, false
}

// Kind says what sort of value this is, as people would put it.
func Kind(v any) string {
	switch v.(type) {
	case nil:
		return "empty"
	case string:
		return "text"
	case bool:
		return "true or false"
	case json.Number:
		return "a number"
	case []any:
		return "a list"
	}
	return "a group of fields"
}

// Label is a field name as people read it.
func Label(field string) string { return strings.ReplaceAll(field, "_", " ") }
