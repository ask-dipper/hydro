package dataset

import (
	"errors"
	"reflect"

	"github.com/ask-dipper/dipper/internal/item"
)

// Comparison counts differences by key, not by position in the source.
// A one-sided record is not necessarily a creation or deletion: the two
// versions may cover different dates.
type Comparison struct {
	Changed, Unchanged, OnlyBefore, OnlyAfter int
	Details                                   []Difference
}

// Difference contains an identifier and just the fields that changed.
// A nil Before or After means the entire record is absent on that side.
type Difference struct {
	Key           item.Item
	Before, After item.Item
}

// Compare compares exactly what was stored. Object field order is
// immaterial, but a different numeric representation can matter to readers.
func Compare(before, after Snapshot, details bool) (Comparison, error) {
	if !before.SameSource(after.Info) || before.TimeZone != after.TimeZone {
		return Comparison{}, errors.New("versions must have the same source, selection and time zone")
	}
	first, err := before.index()
	if err != nil {
		return Comparison{}, err
	}
	last, err := after.index()
	if err != nil {
		return Comparison{}, err
	}
	var result Comparison
	for id, row := range first {
		newer, ok := last[id]
		if !ok {
			result.OnlyBefore++
		} else {
			delete(last, id)
			if reflect.DeepEqual(row, newer) {
				result.Unchanged++
				continue
			}
			result.Changed++
		}
		if details {
			result.Details = append(result.Details, difference(before.Key, row, newer))
		}
	}
	result.OnlyAfter = len(last)
	if details {
		for _, row := range last {
			result.Details = append(result.Details, difference(before.Key, nil, row))
		}
	}
	return result, nil
}

func (s Snapshot) index() (map[string]item.Item, error) {
	rows, err := s.rows()
	if err != nil {
		return nil, err
	}
	result := make(map[string]item.Item, len(rows))
	for _, row := range rows {
		id, err := key(row, s.Key)
		if err != nil || result[id] != nil {
			return nil, errors.New("cannot verify unique record keys in the stored version")
		}
		result[id] = row
	}
	return result, nil
}

func difference(keys []string, before, after item.Item) Difference {
	row := before
	if row == nil {
		row = after
	}
	d := Difference{Key: make(item.Item, len(keys))}
	for _, field := range keys {
		d.Key[field] = row[field]
	}
	if before == nil {
		d.After = item.Item{}
		return d
	}
	if after == nil {
		d.Before = item.Item{}
		return d
	}
	d.Before = item.Item{}
	d.After = item.Item{}
	for field := range before.With(after) {
		a, had := before[field]
		b, has := after[field]
		if had == has && reflect.DeepEqual(a, b) {
			continue
		}
		if had {
			d.Before[field] = a
		}
		if has {
			d.After[field] = b
		}
	}
	return d
}
