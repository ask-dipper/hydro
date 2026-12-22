package state

import (
	"strings"
	"testing"
	"time"

	"github.com/ask-dipper/dipper/internal/dataset"
	"github.com/ask-dipper/dipper/internal/query"
)

// A refresh can begin between the CLI's final read and its decision.
func TestRefreshDuringApproval(t *testing.T) {
	ctx, dir := t.Context(), t.TempDir()
	s := testStore(t, dir)
	reader := testStore(t, dir)
	now := time.Now().UTC()
	info := dataset.Info{Sync: "daily", Connection: "source", Collection: "items", Key: []string{"name"}, ObservedAt: now}
	snapshot, err := dataset.Select(info, []byte(`{"items":[{"name":"A"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	complete := func(run *Refresh) {
		t.Helper()
		if _, err := run.Publish(ctx, snapshot, 1); err != nil {
			t.Fatal(err)
		}
		if err := run.Close("publish"); err != nil {
			t.Fatal(err)
		}
	}
	first, err := s.BeginSync(ctx, info.Sync)
	if err != nil {
		t.Fatal(err)
	}
	complete(first)
	p := Proposal{Name: "A", Target: "items", Input: query.Evidence{Name: info.Sync, ObservedAt: now, Digest: "digest", Stored: query.Retained{Number: 1, Latest: true, MaxAge: time.Hour, OldestAt: now}}}
	pinned := p
	pinned.Name = "B"
	pinned.Input.Stored.Latest = false
	// A stored input nested under a calculation has the same protection.
	pinned.Input = query.Evidence{Name: "total", Digest: "computed", Inputs: []query.Dependency{
		{Table: "current", Source: pinned.Input},
	}}
	rows, err := reader.Suggest(ctx, "work", p.Input, []Proposal{p})
	if err != nil {
		t.Fatal(err)
	}
	other, err := reader.Suggest(ctx, "pinned", pinned.Input, []Proposal{pinned})
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.BeginSync(ctx, info.Sync)
	if err != nil {
		t.Fatal(err)
	}
	blocked := func(id int64) {
		t.Helper()
		err := reader.Start(ctx, id, "test", Attempt{}, nil)
		if err == nil || !strings.Contains(err.Error(), "no longer available or current") {
			t.Fatalf("expected stale decision, got %v", err)
		}
	}
	blocked(rows[0].ID)
	if _, err := reader.Suggest(ctx, "work", p.Input, []Proposal{p}); err == nil {
		t.Fatal("accepted stale proposal while refreshing")
	}
	complete(second)
	blocked(rows[0].ID)
	blocked(other[0].ID)
	fresh := p.Input
	fresh.Stored.Number = 2
	saved, err := reader.Suggest(ctx, "work", fresh, []Proposal{p})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := reader.Suggest(ctx, "work", p.Input, nil); err == nil {
		t.Error("accepted stale empty result")
	}
	if _, err := reader.Suggest(ctx, "work", p.Input, nil, Block{Proposal: p, Because: []string{"stale"}}); err == nil {
		t.Error("accepted stale blocked result")
	}
	got, err := reader.Get(ctx, saved[0].ID)
	if err != nil || got.Status != Waiting || got.Input.Stored.Number != 2 {
		t.Fatalf("stale run replaced fresh result: %+v %v", got, err)
	}
	waiting, err := reader.Waiting(ctx)
	if err != nil || len(waiting) != 2 {
		t.Fatalf("lost waiting proposals: %v %v", waiting, err)
	}
}
