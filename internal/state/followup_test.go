package state

import (
	"strings"
	"testing"

	"github.com/ask-dipper/dipper/internal/query"
)

// Two callers may both be retrying after losing a response. Only the first
// should append a report. A later correction must never erase it.
func TestConcurrentReports(t *testing.T) {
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
	s := stores[0]
	rows, err := s.Suggest(ctx, "tidy", query.Evidence{}, []Proposal{{Name: "One", Target: "things", Expected: "one less"}})
	if err != nil {
		t.Fatal(err)
	}
	id := rows[0].ID
	f := FollowUp{ReportedBy: "me", Actual: "one more"}
	if _, err := s.Report(ctx, id, f); err == nil {
		t.Fatal("accepted report for a waiting proposal")
	}
	if err := s.Start(ctx, id, "me", Attempt{}, nil); err != nil {
		t.Fatal(err)
	}
	if err := s.Finish(ctx, id, nil); err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	results := make(chan bool, 2)
	for _, s := range stores {
		go func() {
			<-start
			added, err := s.Report(ctx, id, f)
			if err != nil {
				t.Error(err)
			}
			results <- added
		}()
	}
	close(start)
	first, second := <-results, <-results
	if first == second {
		t.Fatal("expected exactly one new report")
	}
	for _, bad := range []string{"\x1b[2J", "\u034f", "one\nmore", strings.Repeat("x", 2001)} {
		if _, err := s.Report(ctx, id, FollowUp{Actual: bad, ReportedBy: "me"}); err == nil {
			t.Fatal("accepted ambiguous report")
		}
	}
	f.Actual = "one less"
	if added, err := s.Report(ctx, id, f); err != nil || !added {
		t.Fatalf("correction: %v %v", added, err)
	}
	r, err := s.Record(ctx, id, false)
	if err != nil || len(r.Reports) != 2 || r.Reports[0].Actual != "one more" || r.Reports[1].Actual != "one less" || r.Status != Done {
		t.Fatalf("unexpected reports: %+v: %v", r, err)
	}
}
