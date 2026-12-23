package stock

import (
	"errors"
	"time"
)

// Day is a calendar date in the shop's own time zone.
type Day struct{ midnight time.Time }

const dayFormat = "2006-01-02"

// DayOf returns the date of a moment in the shop's time zone.
func DayOf(t time.Time, zone *time.Location) Day {
	y, m, d := t.In(zone).Date()
	return Day{time.Date(y, m, d, 0, 0, 0, 0, time.UTC)}
}

// Add returns the date some days later, or earlier if days is negative.
func (d Day) Add(days int) Day { return Day{d.midnight.AddDate(0, 0, days)} }

// Sub returns how many days d is after other.
func (d Day) Sub(other Day) int { return int(d.midnight.Sub(other.midnight).Hours() / 24) }

// Before reports whether d is earlier than other.
func (d Day) Before(other Day) bool { return d.midnight.Before(other.midnight) }

// In returns the moment the date begins in a time zone.
func (d Day) In(zone *time.Location) time.Time {
	y, m, day := d.midnight.Date()
	return time.Date(y, m, day, 0, 0, 0, 0, zone)
}

func (d Day) String() string { return d.midnight.Format(dayFormat) }

// MarshalText writes the date as 2006-01-02.
func (d Day) MarshalText() ([]byte, error) { return []byte(d.String()), nil }

// UnmarshalText reads what MarshalText wrote.
func (d *Day) UnmarshalText(text []byte) error {
	t, err := time.Parse(dayFormat, string(text))
	if err != nil {
		return errors.New("a date must look like 2006-01-02")
	}
	d.midnight = t
	return nil
}

// Sales is one read of what a collection's products sold, with their stock.
// Unless Complete is true, it must not be used.
type Sales struct {
	Snapshot
	Currency string `json:"currency"`
	Zone     string `json:"time_zone"`
	// Sales covers whole days from From up to, but not including, Until.
	From  Day `json:"from"`
	Until Day `json:"until"`
	// Orders is how many were counted, whatever they contained.
	Orders int    `json:"orders"`
	Sales  []Sale `json:"sales"`
	// Ordered is what Dipper has ordered, which the store may not know about.
	Ordered []Ordered `json:"ordered,omitempty"`
}

// Ordered is one line of an order that Dipper wrote.
type Ordered struct {
	Variant  string    `json:"variant"`
	Quantity int       `json:"quantity"`
	Order    string    `json:"order"`
	Placed   time.Time `json:"placed"`
	Due      time.Time `json:"due"`
}

// Sale is one line of one order. It says nothing about who bought it.
type Sale struct {
	Variant string `json:"variant"`
	Day     Day    `json:"day"`
	Sold    int    `json:"sold"`
	// Returned is how many of those were later returned or taken off the order.
	Returned int `json:"returned"`
}
