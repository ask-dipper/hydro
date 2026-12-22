// Package query describes a read that does not create a stored dataset.
package query

import (
	"context"
	"encoding/json"
	"errors"
	"time"
)

// Request carries a statement and optional calendar dates in the source's zone.
type Request struct {
	Text string
	View string
	From string
	To   string
}

// Validate checks the exclusive end date before contacting a source.
func (r Request) Validate() error {
	if r.From == "" && r.To == "" {
		return nil
	}
	start, errStart := time.Parse(time.DateOnly, r.From)
	end, errEnd := time.Parse(time.DateOnly, r.To)
	if errStart != nil || errEnd != nil || !end.After(start) {
		return errors.New("use --from YYYY-MM-DD and a later --to YYYY-MM-DD (end excluded)")
	}
	return nil
}

// Source binds an authorized reader to the account verified for this command.
type Source struct {
	ID, Name string
	Reader
}

// Reader returns a complete result or an error. It must refuse writes.
type Reader interface {
	Read(context.Context, Request) (Result, error)
	Today() (time.Time, error)
}

// Dated identifies lists whose records reflect the requested period, as
// distinct from current values fetched alongside them.
type Dated interface {
	PeriodField(collection string) string
}

// Result describes the data at the source, independently of how it is shown.
type Result struct {
	// Definition identifies a published calculation without disclosing its SQL.
	Definition string          `json:"-"`
	TimeZone   string          `json:"timeZone"`
	Data       json.RawMessage `json:"data"`
}
