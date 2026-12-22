package state

import (
	"strings"
	"testing"
)

// An interrupted change can't be reached reliably through the CLI: Dipper has
// to die between recording an approval and recording the result.
func TestInterruptedChangeBlocksOthers(t *testing.T) {
	ctx, dir := t.Context(), t.TempDir()
	open := func() *Store {
		s, err := Open(ctx, dir)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	suggest := func(s *Store, connection string, to string) int64 {
		saved, err := s.Suggest(ctx, "tidy-up", []Proposal{{Connection: connection, Target: "json-file:data.json#things", Name: "One", Set: to}})
		if err != nil {
			t.Fatal(err)
		}
		return saved[0].ID
	}

	s := open()
	first := suggest(s, "main", "110")
	if err := s.Start(ctx, first, "me"); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil { // Dipper dies here.
		t.Fatal(err)
	}

	s = open()
	defer func() { _ = s.Close() }()
	if err := s.Start(ctx, first, "me"); err == nil {
		t.Error("the interrupted change was started again")
	}
	// A second connection to the same items is no way around it.
	second := suggest(s, "other", "120")
	if err := s.Start(ctx, second, "me"); err == nil || !strings.Contains(err.Error(), "nobody knows yet whether #1") {
		t.Errorf("another change to the same item: got %v", err)
	}
}
