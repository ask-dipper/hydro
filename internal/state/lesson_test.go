package state

import (
	"strings"
	"testing"

	"github.com/ask-dipper/dipper/internal/query"
)

// The review and later approval can each span a new report. Consent to
// reuse report one must never be inherited by report two.
func TestCorrectionDuringReview(t *testing.T) {
	ctx, dir := t.Context(), t.TempDir()
	a, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	b, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = b.Close() }()
	p := Proposal{Target: "json-file:things.json#list", Key: "name", Name: "One", Expected: "fewer"}
	next := func() Proposal {
		t.Helper()
		rows, err := a.Suggest(ctx, "tidy", query.Evidence{}, []Proposal{p})
		if err != nil || len(rows) != 1 {
			t.Fatalf("suggest: %+v %v", rows, err)
		}
		return rows[0]
	}
	id := next().ID
	if err := a.Start(ctx, id, "me", Attempt{}, nil); err != nil {
		t.Fatal(err)
	}
	if err := a.Finish(ctx, id, nil); err != nil {
		t.Fatal(err)
	}
	draft := func(actual string) Advice {
		t.Helper()
		if _, err := b.Report(ctx, id, FollowUp{ReportedBy: "them", Actual: actual}); err != nil {
			t.Fatal(err)
		}
		r, err := a.Record(ctx, id, false)
		if err != nil {
			t.Fatal(err)
		}
		d, err := r.Draft("")
		if err != nil {
			t.Fatal(err)
		}
		return d
	}
	first := draft("fewer")
	second := draft("more")
	if err := a.AcceptLesson(ctx, first, "me"); err == nil || !strings.Contains(err.Error(), "not the latest") {
		t.Fatalf("stale report: %v", err)
	}
	if err := b.AcceptLesson(ctx, second, "them"); err != nil {
		t.Fatal(err)
	}
	waiting := next()
	if len(waiting.Advice) != 1 || waiting.Advice[0] != second {
		t.Fatalf("missing reminder: %+v", waiting)
	}
	draft("no change")
	if err := a.Start(ctx, waiting.ID, "me", Attempt{}, nil); err == nil || !strings.Contains(err.Error(), "advice") {
		t.Fatalf("accepted stale advice: %v", err)
	}
	fresh := next()
	if len(fresh.Advice) > 0 || fresh.ID == waiting.ID {
		t.Fatalf("old reminder: %+v", fresh)
	}
	// A legacy target that could also name a different file and list must
	// never share a reminder with today's unambiguous destination.
	if err := lessonTarget("json-file:a#b#c", "id", "a"); err == nil {
		t.Fatal("accepted an ambiguous old target")
	}
	if err := lessonTarget("json-file:a#b#c", "id", "a#b"); err != nil {
		t.Fatal(err)
	}
}
