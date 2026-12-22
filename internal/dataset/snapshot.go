// Package dataset validates and versions explicitly selected local data.
package dataset

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/query"
)

// Info describes a complete version, without the source rows.
type Info struct {
	query.Observation
	Sync       string   `json:"sync"`
	Version    int64    `json:"version"`
	Query      string   `json:"query,omitempty"`
	Collection string   `json:"collection"`
	Key        []string `json:"key"`
	DateField  string   `json:"dateField,omitempty"`
	Coverage   []Span   `json:"coverage,omitempty"`
	Rows       int      `json:"rows"`
}

// SameSource protects against combining, or exposing, versions under a
// different definition. The period, observation time and retention may vary.
func (i Info) SameSource(other Info) bool {
	return i.Sync == other.Sync && i.Query == other.Query &&
		i.Collection == other.Collection && slices.Equal(i.Key, other.Key) && i.DateField == other.DateField &&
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
	var object map[string]json.RawMessage
	if !data.IsValid() || json.Unmarshal(data, &object) != nil {
		return Snapshot{}, errors.New("expected one valid JSON object without repeated field names")
	}
	var rows []item.Item
	if item.Decode(object[info.Collection], &rows) != nil || rows == nil {
		return Snapshot{}, fmt.Errorf("expected a complete list of records in %q", info.Collection)
	}
	if info.DateField != "" {
		info.Coverage = []Span{{From: info.From, To: info.To, ObservedAt: info.ObservedAt}}
	}
	return build(info, rows)
}

func build(info Info, rows []item.Item) (Snapshot, error) {
	if info.DateField != "" {
		if err := validateDates(info, rows); err != nil {
			return Snapshot{}, err
		}
	}
	seen := map[string]int{}
	for i, row := range rows {
		identity, err := key(row, info.Key)
		if err != nil {
			return Snapshot{}, fmt.Errorf("row %d: %w", i+1, err)
		}
		if first := seen[identity]; first != 0 {
			return Snapshot{}, fmt.Errorf("rows %d and %d have the same key; no version saved", first, i+1)
		}
		seen[identity] = i + 1
	}
	data, err := item.Encode(map[string][]item.Item{info.Collection: rows})
	if err != nil {
		return Snapshot{}, errors.New("could not encode the selected records")
	}
	info.Rows = len(rows)
	return Snapshot{Info: info, Data: data}, nil
}

func key(row item.Item, fields []string) (string, error) {
	parts := make([]string, len(fields))
	for i, field := range fields {
		value := row[field]
		if text, ok := value.(string); ok && item.Identity(text) != "" {
			parts[i] = "text:" + item.Identity(text)
		} else if number, ok := item.Number(value); ok {
			parts[i] = "number:" + number.RatString()
		} else {
			return "", fmt.Errorf("key field %q must be nonempty text or a plain number", field)
		}
	}
	encoded, err := json.Marshal(parts)
	return string(encoded), err
}
