// Package dataset validates and versions explicitly selected local data.
package dataset

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"

	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/query"
)

// Info describes a complete version, without the source rows.
type Info struct {
	query.Observation
	Sync        string            `json:"sync"`
	Version     int64             `json:"version"`
	Query       string            `json:"query,omitempty"`
	Collection  string            `json:"collection"`
	Key         []string          `json:"key"`
	Fields      map[string]string `json:"fields,omitempty"`
	RequireRows bool              `json:"requireRows,omitempty"`
	DateField   string            `json:"dateField,omitempty"`
	Coverage    []Span            `json:"coverage,omitempty"`
	Rows        int               `json:"rows"`
}

// SameSource protects against combining, or exposing, versions under a
// different definition. The period, observation time and retention may vary.
func (i Info) SameSource(other Info) bool {
	return i.Sync == other.Sync && i.Query == other.Query &&
		i.Collection == other.Collection && slices.Equal(i.Key, other.Key) && i.DateField == other.DateField &&
		maps.Equal(i.Fields, other.Fields) &&
		i.Connection == other.Connection && i.Account == other.Account &&
		i.Revision == other.Revision && i.Simulation == other.Simulation
}

// Snapshot contains just the chosen list, in the same JSON shape as a query.
type Snapshot struct {
	Info
	Data json.RawMessage `json:"data"`
}

// Select takes a complete list from an answer. An empty list is a complete
// answer; a missing list never means that every record was deleted.
func Select(info Info, data json.RawMessage) (Snapshot, error) {
	rows, err := Rows(data, info.Collection)
	if err != nil {
		return Snapshot{}, err
	}
	if info.DateField != "" {
		info.Coverage = []Span{{From: info.From, To: info.To, ObservedAt: info.ObservedAt, BatchRows: len(rows)}}
	}
	return build(info, rows)
}

func build(info Info, rows []item.Item) (Snapshot, error) {
	// Check each incoming batch before overlaying it on older dates. Exclude
	// unselected fields before any serialization or writing to local storage.
	info.Rows = len(rows)
	if info.RequireRows {
		if err := info.CheckNonempty(); err != nil {
			return Snapshot{}, err
		}
	}
	if len(info.Fields) > 0 {
		columns := slices.Sorted(maps.Keys(info.Fields))
		for i, row := range rows {
			selected := make(item.Item, len(columns))
			for _, field := range columns {
				if _, ok := item.ColumnValue(row, field, info.Fields[field]); !ok {
					return Snapshot{}, fmt.Errorf("row %d needs %s (%s)", i+1, field, info.Fields[field])
				}
				selected[field] = row[field]
			}
			rows[i] = selected
		}
	}
	if info.DateField != "" {
		if err := validateDates(info, rows); err != nil {
			return Snapshot{}, err
		}
	}
	if err := ValidateKeys(rows, info.Key); err != nil {
		return Snapshot{}, err
	}
	data, err := item.Encode(map[string][]item.Item{info.Collection: rows})
	if err != nil {
		return Snapshot{}, errors.New("could not encode the selected records")
	}
	return Snapshot{Info: info, Data: data}, nil
}

// Rows extracts a complete list without converting numbers to floating point.
func Rows(data json.RawMessage, collection string) ([]item.Item, error) {
	var object map[string]json.RawMessage
	if !data.IsValid() || json.Unmarshal(data, &object) != nil {
		return nil, errors.New("expected one valid JSON object without repeated field names")
	}
	var rows []item.Item
	if item.Decode(object[collection], &rows) != nil || rows == nil {
		return nil, fmt.Errorf("expected a complete list of records in %q", collection)
	}
	return rows, nil
}

// ValidateKeys checks that every record can be identified unambiguously.
func ValidateKeys(rows []item.Item, fields []string) error {
	seen := map[string]int{}
	for i, row := range rows {
		identity, err := key(row, fields)
		if err != nil {
			return fmt.Errorf("row %d: %w", i+1, err)
		}
		if first := seen[identity]; first != 0 {
			return fmt.Errorf("rows %d and %d have the same key", first, i+1)
		}
		seen[identity] = i + 1
	}
	return nil
}

func key(row item.Item, fields []string) (string, error) {
	parts := make([]string, len(fields))
	for i, field := range fields {
		value := row[field]
		if text, ok := value.(string); ok && item.Identity(text) != "" {
			parts[i] = "text:" + item.Identity(text)
		} else if number, ok := item.Number(value); ok {
			parts[i] = "number:" + number.RatString()
		} else if number, ok := value.(json.Number); ok {
			// Long integer identifiers are exact without decimal arithmetic.
			id, err := number.Int64()
			if err != nil {
				return "", fmt.Errorf("key field %q must be a plain number or 64-bit integer", field)
			}
			parts[i] = "number:" + strconv.FormatInt(id, 10)
		} else {
			return "", fmt.Errorf("key field %q must be nonempty text or a plain number", field)
		}
	}
	encoded, err := json.Marshal(parts)
	return string(encoded), err
}
