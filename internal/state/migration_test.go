package state

import (
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ask-dipper/dipper/internal/query"
)

func TestUnresolvedFileBeforeReceipts(t *testing.T) {
	ctx, dir := t.Context(), t.TempDir()
	// Construct the historical schema directly, without relying on future
	// migrations being reversible.
	const path = "counts#one.json"
	const first, second = 1, 2
	folder := filepath.Join(dir, ".dipper")
	if err := os.Mkdir(folder, 0o700); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", filepath.Join(folder, "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, schema+`
 ALTER TABLE proposals ADD COLUMN item_key TEXT NOT NULL DEFAULT '';
 ALTER TABLE proposals ADD COLUMN input TEXT NOT NULL DEFAULT '';
 `+blockSchema+`
 INSERT INTO proposals(id,routine,connection,action,target,name,before,set_to,summary,reason,expected,note,status,created_at,decided_by)
 VALUES(1,'adjust','','','json-file:counts#one.json#things','One','','','','','','','sending','','original'),
 (2,'adjust','','','json-file:counts#one.json#things','Two','','','','','','','waiting','',NULL),
 (3,'adjust','','','json-file:other.json#things','Three','','','','','','','waiting','',NULL);`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	s, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	r, err := s.Record(ctx, first, false)
	if err != nil || r.Status != Sending || r.DecidedBy != "original" || r.Attempt.Receipt != "" || r.ApprovalTotals != nil {
		t.Fatalf("unexpected migration: %+v, %v", r, err)
	}
	r, err = s.Record(ctx, second, false)
	if err != nil || r.Status != Replaced || !strings.Contains(r.Comment, "cannot be distinguished") {
		t.Fatalf("ambiguous old proposal remains: %+v %v", r, err)
	}
	old, err := s.Record(ctx, 3, false)
	if err != nil || old.Status != Replaced || !strings.Contains(old.Comment, "reading was not recorded") {
		t.Fatalf("legacy file approval remains: %+v %v", old, err)
	}
	fresh, err := s.Suggest(ctx, "adjust", query.Evidence{}, []Proposal{{Target: r.Target, Key: r.Key, Name: "Two"}})
	if err != nil || len(fresh) != 1 || fresh[0].ID == second {
		t.Fatalf("expected a new proposal: %+v %v", fresh, err)
	}
	next := fresh[0].ID
	attempt := Attempt{Destination: path, Receipt: "new"}
	if err := s.Start(ctx, next, "other", attempt, nil); err == nil || !strings.Contains(err.Error(), "dipper check 1") {
		t.Fatalf("did not protect the original file: %v", err)
	}
	if err := s.Resolve(ctx, first, true, "verified earlier change", "checker"); err != nil {
		t.Fatal(err)
	}
	if err := s.Start(ctx, next, "other", attempt, nil); err != nil {
		t.Fatal(err)
	}
	r, err = s.Record(ctx, next, false)
	if err != nil || r.ApprovalTotals == nil || len(r.ApprovalTotals) != 0 {
		t.Fatalf("expected recorded absence of rolling limits: %+v %v", r, err)
	}
	if err := s.Resolve(ctx, first, false, "change my mind", "checker"); err == nil {
		t.Fatal("overwrote an existing resolution")
	}
}
