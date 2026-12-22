package state

import (
	"strings"
	"testing"
)

func TestUnresolvedFileBeforeReceipts(t *testing.T) {
	ctx, dir := t.Context(), t.TempDir()
	s, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	const path = "counts#one.json"
	const target = "json-file:" + path + "#things"
	rows, err := s.Suggest(ctx, "adjust", []Proposal{{Target: target, Name: "One"}, {Target: target, Name: "Two"}})
	if err != nil {
		t.Fatal(err)
	}
	first, second := rows[0].ID, rows[1].ID
	if err := s.Start(ctx, first, "original", Attempt{}, nil); err != nil {
		t.Fatal(err)
	}
	// Restore the schema and data shape used before the file journal.
	_, err = s.db.ExecContext(ctx, `ALTER TABLE proposals DROP COLUMN receipt;
 ALTER TABLE proposals DROP COLUMN destination;
 ALTER TABLE proposals DROP COLUMN checked_by;
 ALTER TABLE proposals DROP COLUMN projection;
 DROP INDEX commitments;
 PRAGMA user_version=4;`)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	r, err := s.Record(ctx, first, false)
	if err != nil || r.Status != Sending || r.DecidedBy != "original" || r.Attempt.Receipt != "" {
		t.Fatalf("unexpected migration: %+v, %v", r, err)
	}
	attempt := Attempt{Destination: path, Receipt: "new"}
	if err := s.Start(ctx, second, "other", attempt, nil); err == nil || !strings.Contains(err.Error(), "dipper check 1") {
		t.Fatalf("did not protect the original file: %v", err)
	}
	if err := s.Resolve(ctx, first, true, "verified earlier change", "checker"); err != nil {
		t.Fatal(err)
	}
	if err := s.Start(ctx, second, "other", attempt, nil); err != nil {
		t.Fatal(err)
	}
	if err := s.Resolve(ctx, first, false, "change my mind", "checker"); err == nil {
		t.Fatal("overwrote an existing resolution")
	}
}
