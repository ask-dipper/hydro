package dataset

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/ask-dipper/dipper/internal/query"
)

func dated(t *testing.T, from, to string, second int64, rows string) Snapshot {
	t.Helper()
	info := Info{Connection: "sample", TimeZone: "UTC", ObservedAt: time.Unix(second, 0).UTC(), From: from, To: to, DateField: "day", Collection: "values", Key: []string{"day", "id"}}
	result, err := Select(info, []byte(`{"values":`+rows+`}`))
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func TestEarlierBatchWithoutProof(t *testing.T) {
	old := dated(t, "2026-01-01", "2026-01-07", 1, `[{"day":"2026-01-03","id":"one"}]`)
	old.Coverage[0].BatchRows = 0
	if old.CheckNonempty() == nil {
		t.Fatal("accepted an old period without a batch record")
	}
	patch := dated(t, "2026-01-03", "2026-01-04", 2, `[{"day":"2026-01-03","id":"one"}]`)
	patch.RequireRows = true
	if _, err := patch.Extend(old); err == nil {
		t.Fatal("accepted retained dates without a batch record")
	}
	full := dated(t, "2026-01-01", "2026-01-07", 3, `[{"day":"2026-01-03","id":"one"}]`)
	full.RequireRows = true
	if _, err := full.Extend(old); err != nil {
		t.Fatal(err)
	}
}

func TestFreshnessAcrossWindows(t *testing.T) {
	old := dated(t, "2026-01-01", "2026-01-07", 1, "[]")
	patch := dated(t, "2026-01-06", "2026-01-07", 3601, "[]")
	combined, err := patch.Extend(old)
	if err != nil {
		t.Fatal(err)
	}
	requirement := query.Retained{Number: 2, Latest: true, MaxAge: time.Hour, OldestAt: combined.OldestRead()}
	if err := requirement.Fresh("measurements", combined.ObservedAt, patch.ObservedAt); err != nil {
		t.Fatal(err)
	}
	if err := requirement.Fresh("measurements", combined.ObservedAt, patch.ObservedAt.Add(time.Nanosecond)); err == nil || !strings.Contains(err.Error(), "too old") {
		t.Fatalf("forgot older range: %v", err)
	}
	if err := requirement.Fresh("measurements", combined.ObservedAt, old.ObservedAt); err == nil {
		t.Fatal("accepted a future observation")
	}
}

// The visible CLI can exercise backfills. Varying a period's underlying
// records between reads requires a source other than the frozen demo.
func TestDatedCorrections(t *testing.T) {
	old := dated(t, "2026-01-01", "2026-01-07", 1, `[
 {"day":"2026-01-01","id":"a","v":1},
 {"day":"2026-01-03","id":"b","v":2},
 {"day":"2026-01-03","id":"c","v":3},
 {"day":"2026-01-06","id":"a","v":4}]`)
	patch := dated(t, "2026-01-02", "2026-01-04", 2, `[{"day":"2026-01-03","id":"b","v":5}]`)
	want := dated(t, "2026-01-01", "2026-01-07", 2, `[
 {"day":"2026-01-01","id":"a","v":1},
 {"day":"2026-01-03","id":"b","v":5},
 {"day":"2026-01-06","id":"a","v":4}]`)
	got, err := patch.Extend(old)
	if err != nil {
		t.Fatal(err)
	}
	wantSpans := []Span{{old.From, patch.From, old.ObservedAt, 4}, patch.Coverage[0], {patch.To, old.To, old.ObservedAt, 4}}
	if got.Rows != 3 || string(got.Data) != string(want.Data) || !slices.Equal(got.Coverage, wantSpans) {
		t.Fatalf("after correction: %+v, %s", got.Info, got.Data)
	}
	empty := dated(t, "2026-01-01", "2026-01-05", 3, `[]`)
	got, err = empty.Extend(got)
	if err != nil || got.Rows != 1 || !strings.Contains(string(got.Data), "2026-01-06") || len(got.Coverage) != 2 || got.Coverage[1].ObservedAt != old.ObservedAt {
		t.Fatalf("after deletion: %+v %v", got, err)
	}
	empty.TimeZone = "America/Denver"
	if _, err := empty.Extend(old); err == nil {
		t.Fatal("mixed different source calendars")
	}
	for _, rows := range []string{`[{"day":"2026-01-07","id":"x"}]`, `[{"day":"2026-01-00","id":"x"}]`, `[{"day":"2026-01-02T11:00:00Z","id":"x"}]`, `[{"day":2,"id":"x"}]`} {
		if _, err := Select(old.Info, []byte(`{"values":`+rows+`}`)); err == nil {
			t.Fatalf("accepted %s", rows)
		}
	}
}
