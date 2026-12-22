package dataset

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/query"
)

// Span is one uninterrupted range of complete source days read together.
// It records coverage even on days when the answer contained no records.
type Span struct {
	From       string    `json:"from"`
	To         string    `json:"toExclusive"`
	ObservedAt time.Time `json:"observedAt"`
	// Count for the original read, even if a later edit splits the span.
	// Zero means there is no proof that the batch contained any records.
	BatchRows int `json:"batchRows,omitempty"`
}

// CheckNonempty applies the current requirement to every contributing read.
// A successful but empty read and an older read without proof both need
// replacing, even when rows from other dates keep the total above zero.
func (i Info) CheckNonempty() error {
	if i.Rows == 0 {
		return errors.New("expected at least one record")
	}
	if i.DateField != "" && len(i.Coverage) == 0 {
		return errors.New("no batch history; refresh the complete range")
	}
	for _, part := range i.Coverage {
		if part.BatchRows <= 0 {
			return fmt.Errorf("expected at least one record per batch; cannot confirm %s to %s (end excluded), refresh that range", part.From, part.To)
		}
	}
	return nil
}

// OldestRead reports the age of the least recently refreshed part.
func (i Info) OldestRead() time.Time {
	oldest := i.ObservedAt
	for _, part := range i.Coverage {
		if part.ObservedAt.Before(oldest) {
			oldest = part.ObservedAt
		}
	}
	return oldest
}

// Extend replaces the whole newly read range, including any deletions. Never
// describe a gap between independent reads as a period with zero activity.
func (s Snapshot) Extend(previous Snapshot) (Snapshot, error) {
	if !s.SameSource(previous.Info) || s.TimeZone != previous.TimeZone || s.DateField == "" || len(s.Coverage) != 1 || len(previous.Coverage) == 0 {
		return Snapshot{}, errors.New("dated refreshes must use the same source, selection and time zone")
	}
	if s.To < previous.From || s.From > previous.To {
		return Snapshot{}, fmt.Errorf("the requested dates leave a gap; overlap or touch the existing range %s to %s (end excluded)", previous.From, previous.To)
	}
	rows, err := s.rows()
	if err != nil {
		return Snapshot{}, err
	}
	old, err := previous.rows()
	if err != nil {
		return Snapshot{}, err
	}
	for _, row := range old {
		date, ok := row[s.DateField].(string)
		if !ok {
			return Snapshot{}, errors.New("a stored record has no date")
		}
		if date < s.From || date >= s.To {
			rows = append(rows, row)
		}
	}
	info := s.Info
	info.From = min(s.From, previous.From)
	info.To = max(s.To, previous.To)
	info.Coverage = overlay(previous.Coverage, s.Coverage[0])
	return build(info, rows)
}

func (s Snapshot) rows() ([]item.Item, error) {
	var data map[string][]item.Item
	if item.Decode(s.Data, &data) != nil || data[s.Collection] == nil || len(data[s.Collection]) != s.Rows {
		return nil, errors.New("inconsistent records for the selected list")
	}
	return data[s.Collection], nil
}

func overlay(old []Span, current Span) []Span {
	spans := make([]Span, 0, len(old)+2)
	// A correction in the middle of one previous read can leave two
	// separate pieces with the same original observation time.
	for _, part := range old {
		if part.From < current.From {
			part.To = min(part.To, current.From)
			spans = append(spans, part)
		}
	}
	spans = append(spans, current)
	for _, part := range old {
		if part.To > current.To {
			part.From = max(part.From, current.To)
			spans = append(spans, part)
		}
	}
	return spans
}

func validateDates(info Info, rows []item.Item) error {
	if info.TimeZone == "" || !slices.Contains(info.Key, info.DateField) {
		return errors.New("dated records need a time zone and a key including the date")
	}
	next := info.From
	for _, part := range info.Coverage {
		period := query.Request{From: part.From, To: part.To}
		if part.ObservedAt.IsZero() || part.From == "" || part.From != next || period.Validate() != nil {
			return errors.New("missing or overlapping coverage for dated records")
		}
		next = part.To
	}
	if len(info.Coverage) == 0 || next != info.To {
		return errors.New("incomplete coverage for dated records")
	}
	for i, row := range rows {
		date, _ := row[info.DateField].(string)
		if _, err := time.Parse(time.DateOnly, date); err != nil || date < info.From || date >= info.To {
			return fmt.Errorf("row %d: expected %q to be a date in the requested period", i+1, info.DateField)
		}
	}
	slices.SortStableFunc(rows, func(a, b item.Item) int {
		return strings.Compare(a[info.DateField].(string), b[info.DateField].(string))
	})
	return nil
}
