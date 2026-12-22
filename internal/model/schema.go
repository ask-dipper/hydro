// Package model computes shared, typed results from selected input fields.
package model

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/ask-dipper/dipper/internal/dataset"
	"github.com/ask-dipper/dipper/internal/item"
)

// Schema describes a table before any source is read. A trailing question
// mark permits an explicit null. A missing field is always an error.
type Schema struct {
	Fields      map[string]string `yaml:"fields"`
	Key         []string          `yaml:"key"`
	RequireRows bool              `yaml:"require_rows"`
}

// Table contains a complete input. Only declared columns enter a calculation.
type Table struct {
	Schema
	Rows []item.Item
}

var identifier = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,62}$`)

func names(names []string) error {
	seen := map[string]bool{}
	for _, name := range names {
		canonical := strings.ToLower(name)
		if !identifier.MatchString(name) || strings.HasPrefix(canonical, "sqlite_") || canonical == "rowid" || canonical == "_rowid_" || canonical == "oid" {
			return fmt.Errorf("use a simple, non-reserved SQL name instead of %q", name)
		}
		if seen[canonical] {
			return fmt.Errorf("%q is repeated with different capitalization", name)
		}
		seen[canonical] = true
	}
	return nil
}

func (s Schema) columns() []string { return slices.Sorted(maps.Keys(s.Fields)) }

// Validate checks field names, types and keys without reading any rows.
func (s Schema) Validate() error {
	columns := s.columns()
	if len(columns) == 0 || len(columns) > 64 {
		return errors.New("declare between 1 and 64 fields")
	}
	if err := names(columns); err != nil {
		return err
	}
	for _, col := range columns {
		switch strings.TrimSuffix(s.Fields[col], "?") {
		case "integer", "text", "boolean":
		default:
			return fmt.Errorf("field %q needs a type: integer, text or boolean (append ? to allow null)", col)
		}
	}
	seen := map[string]bool{}
	for _, col := range s.Key {
		if _, ok := s.Fields[col]; !ok || seen[col] {
			return fmt.Errorf("key %q must name a distinct declared field", col)
		}
		if kind := s.Fields[col]; kind != "text" && kind != "integer" {
			return fmt.Errorf("key %q must be non-nullable text or integer", col)
		}
		seen[col] = true
	}
	return nil
}

func (s Schema) check(rows []item.Item) error {
	if s.RequireRows && len(rows) == 0 {
		return errors.New("expected at least one record")
	}
	if len(s.Key) > 0 {
		return dataset.ValidateKeys(rows, s.Key)
	}
	return nil
}

// Fingerprint accounts for every selected value, even if two changes
// cancel each other out in the final result. Ignore unrelated fields.
func (t Table) Fingerprint() (string, error) {
	h := sha256.New()
	enc := json.NewEncoder(h)
	columns := t.columns()
	if err := enc.Encode(columns); err != nil {
		return "", err
	}
	values := make([]any, len(columns))
	for _, row := range t.Rows {
		for i, field := range columns {
			value, ok := row[field]
			if !ok {
				return "", fmt.Errorf("missing %s", field)
			}
			values[i] = value
		}
		if err := enc.Encode(values); err != nil {
			return "", err
		}
	}
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}

func (s Schema) value(row item.Item, col string) (any, bool) {
	v, exists := row[col]
	if !exists {
		return nil, false
	}
	return inputValue(v, s.Fields[col])
}

// Convert only exact representations. Don't let SQLite's column affinity
// silently turn an empty string, decimal, boolean or missing field into zero.
func inputValue(v any, kind string) (any, bool) {
	base, nullable := strings.CutSuffix(kind, "?")
	if v == nil {
		return nil, nullable
	}
	switch base {
	case "text":
		text, ok := v.(string)
		return text, ok && validText(text)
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

func outputValue(v any, kind string) (any, bool) {
	base, nullable := strings.CutSuffix(kind, "?")
	if v == nil {
		return nil, nullable
	}
	switch v := v.(type) {
	case string:
		return v, base == "text" && validText(v)
	case int64:
		if base == "boolean" {
			return v == 1, v == 0 || v == 1
		}
		return json.Number(fmt.Sprint(v)), base == "integer"
	}
	return nil, false
}

func validText(s string) bool { return utf8.ValidString(s) && !strings.ContainsRune(s, 0) }
