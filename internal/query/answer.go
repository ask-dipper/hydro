package query

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"time"
)

// Observation identifies a read, without the statement, credentials or rows.
type Observation struct {
	Connection string    `json:"connection"`
	Account    string    `json:"account"`
	Simulation bool      `json:"simulation"`
	Revision   string    `json:"revision"`
	ObservedAt time.Time `json:"observedAt"`
	From       string    `json:"from,omitempty"`
	To         string    `json:"toExclusive,omitempty"`
	TimeZone   string    `json:"timeZone"`
}

// Answer is what a person or a routine receives for the same question.
type Answer struct {
	Observation
	Data json.RawMessage `json:"data"`
}

// Evidence ties a proposal to one saved definition and the facts it saw.
// An arbitrary script can depend on any part of the result. Treat any
// change as significant, without keeping the result itself.
type Evidence struct {
	Observation
	Name   string `json:"name"`
	Digest string `json:"digest"`
}

// Evidence records a fingerprint rather than a copy of the answer.
func (a Answer) Evidence(name string) Evidence {
	return Evidence{Observation: a.Observation, Name: name, Digest: fmt.Sprintf("%x", sha256.Sum256(a.Data))}
}

// Facts omits the time of reading so the same facts compare equal on a rerun.
func (e Evidence) Facts() Evidence {
	e.ObservedAt = time.Time{}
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
