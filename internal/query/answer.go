package query

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
	"time"
)

// Observation identifies a read, without the statement, credentials or rows.
type Observation struct {
	Connection    string    `json:"connection"`
	Account       string    `json:"account"`
	Simulation    bool      `json:"simulation"`
	Revision      string    `json:"revision"`
	ObservedAt    time.Time `json:"observedAt"`
	From          string    `json:"from,omitempty"`
	To            string    `json:"toExclusive,omitempty"`
	TimeZone      string    `json:"timeZone,omitempty"`
	View          string    `json:"view,omitempty"`
	SourceVersion string    `json:"sourceVersion,omitempty"`
}

// Answer is what a person or a routine receives for the same question.
type Answer struct {
	Observation
	Data json.RawMessage `json:"data"`
}

// Retained identifies the exact copy used and, on a rolling history,
// the oldest read contributing to it.
type Retained struct {
	Number   int64         `json:"number"`
	Latest   bool          `json:"latest"`
	MaxAge   time.Duration `json:"maxAge,omitempty"`
	OldestAt time.Time     `json:"oldestAt"`
}

// AgeLimit formats the limit in whole hours, minutes or seconds.
func (r Retained) AgeLimit() string {
	switch {
	case r.MaxAge%time.Hour == 0:
		return fmt.Sprintf("%dh", r.MaxAge/time.Hour)
	case r.MaxAge%time.Minute == 0:
		return fmt.Sprintf("%dm", r.MaxAge/time.Minute)
	default:
		return r.MaxAge.String()
	}
}

// Fresh refuses stale data, including old ranges in a recent backfill.
func (r Retained) Fresh(name string, observed, now time.Time) error {
	if r.OldestAt.IsZero() || observed.IsZero() || observed.After(now) || r.OldestAt.After(observed) {
		return fmt.Errorf("could not verify when %s version %d was read", name, r.Number)
	}
	if r.MaxAge > 0 && now.Sub(r.OldestAt) > r.MaxAge {
		return fmt.Errorf("%s version %d is too old (max_age %s); refresh the required data before using it", name, r.Number, r.AgeLimit())
	}
	return nil
}

// Dependency names an input to a model. Its evidence carries the source
// and a fingerprint of the selected fields, never a copy of the rows.
type Dependency struct {
	Table      string   `json:"table"`
	Collection string   `json:"collection"`
	Source     Evidence `json:"source"`
}

// Evidence ties a proposal to one saved definition and the facts it saw.
// An arbitrary script can depend on any part of the result. Treat any
// change as significant, without keeping the result itself.
type Evidence struct {
	Observation
	Name   string       `json:"name"`
	File   bool         `json:"file,omitempty"`
	Digest string       `json:"digest"`
	Stored Retained     `json:"stored,omitzero"`
	Inputs []Dependency `json:"inputs,omitempty"`
}

// Digest fingerprints exact input bytes without retaining their contents.
func Digest(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }

// Evidence records a fingerprint rather than a copy of the answer.
func (a Answer) Evidence(name string) Evidence {
	return Evidence{Observation: a.Observation, Name: name, Digest: Digest(a.Data)}
}

// Facts ignores a changing query time. Stored versions keep their read time.
func (e Evidence) Facts() Evidence {
	if e.Stored.Number == 0 {
		e.ObservedAt = time.Time{}
	}
	e.Inputs = slices.Clone(e.Inputs)
	for i, source := range e.Inputs {
		e.Inputs[i].Source = source.Source.Facts()
	}
	return e
}

// LastDays counts calendar dates, independent of the number of hours in each.
// The source provides its own current local date, including in simulations.
func (r Request) LastDays(today time.Time, days int) Request {
	y, m, d := today.Date()
	end := time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
	r.From = end.AddDate(0, 0, -days).Format(time.DateOnly)
	r.To = end.Format(time.DateOnly)
	return r
}
