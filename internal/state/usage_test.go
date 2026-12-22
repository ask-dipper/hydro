package state

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/goccy/go-yaml"

	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/limits"
	"github.com/ask-dipper/dipper/internal/query"
)

func weekly(t *testing.T) limits.Totals {
	t.Helper()
	var policy limits.Limits
	if err := yaml.Unmarshal([]byte("size: {max_total: {days: 7, amount: 10}}"), &policy); err != nil {
		t.Fatal(err)
	}
	return policy.Totals()
}

// The approval and the reservation share one transaction. Even separate
// connections cannot both use the same remaining capacity.
func TestConcurrentTotal(t *testing.T) {
	ctx, dir := t.Context(), t.TempDir()
	stores := make([]*Store, 2)
	for i := range stores {
		s, err := Open(ctx, dir)
		if err != nil {
			t.Fatal(err)
		}
		stores[i] = s
		defer func() { _ = s.Close() }()
	}
	rows, err := stores[0].Suggest(ctx, "tidy", query.Evidence{}, []Proposal{{Target: "things", Name: "One", Set: `{"size":6}`}, {Target: "things", Name: "Two", Set: `{"size":6}`}})
	if err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	result := make(chan error, 2)
	rules := weekly(t)
	for i, s := range stores {
		go func() { <-start; result <- s.Start(ctx, rows[i].ID, "test", Attempt{}, rules) }()
	}
	close(start)
	approvals := 0
	for range 2 {
		err := <-result
		if err == nil {
			approvals++
		} else if !strings.Contains(err.Error(), "would total 12") {
			t.Fatalf("unexpected failure: %v", err)
		}
	}
	if approvals != 1 {
		t.Fatalf("got %d approvals", approvals)
	}
}

func TestRollingWindow(t *testing.T) {
	ctx := t.Context()
	s, err := Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	rows, err := s.Suggest(ctx, "tidy", query.Evidence{}, []Proposal{{Target: "things", Name: "One", Before: `{"size":6}`, Set: `{"state":"ready"}`}})
	if err != nil {
		t.Fatal(err)
	}
	rules := weekly(t)
	id := rows[0].ID
	if err := s.Start(ctx, id, "test", Attempt{}, rules); err != nil {
		t.Fatal(err)
	}
	r, err := s.Record(ctx, id, false)
	if err != nil {
		t.Fatal(err)
	}
	at, err := time.Parse(time.RFC3339, r.DecidedAt)
	if err != nil {
		t.Fatal(err)
	}
	check := func(after time.Duration, blocked bool) {
		t.Helper()
		used, err := usage(ctx, s.db, "things", rules, at.Add(after))
		if err != nil {
			t.Fatal(err)
		}
		_, problems := used.Check(item.Item{"size": json.Number("6")})
		if blocked != (len(problems) > 0) {
			t.Fatalf("after %s: unexpected result %v", after, problems)
		}
	}
	const week = 7 * 24 * time.Hour
	check(2*week, true) // unresolved never frees capacity by aging out
	if err := s.Finish(ctx, id, nil); err != nil {
		t.Fatal(err)
	}
	check(week-time.Nanosecond, true)
	check(week, false)
	check(week+time.Hour, false)
}
