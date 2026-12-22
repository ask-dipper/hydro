package state

import (
	"database/sql"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ask-dipper/dipper/internal/dataset"
)

func testStore(t *testing.T, dir string) *Store {
	t.Helper()
	s, err := Open(t.Context(), dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	return s
}

func TestAtomicRefresh(t *testing.T) {
	ctx, dir := t.Context(), t.TempDir()
	s, other := testStore(t, dir), testStore(t, dir)
	info := dataset.Info{Sync: "daily", Connection: "source", Collection: "items", Key: []string{"name"}}
	snapshot, err := dataset.Select(info, []byte(`{"items":[{"name":"A"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	publish := func(want int64, wantErr string) {
		t.Helper()
		run, err := s.BeginSync(ctx, info.Sync)
		if err != nil {
			t.Fatal(err)
		}
		got, err := run.Publish(ctx, snapshot, 30)
		if closeErr := run.Close("publishing the version"); closeErr != nil {
			t.Fatal(closeErr)
		}
		if got != want || (wantErr == "") != (err == nil) || err != nil && !strings.Contains(err.Error(), wantErr) {
			t.Fatalf("publish: got %d,%v", got, err)
		}
	}
	for v := int64(1); v <= 30; v++ {
		publish(v, "")
	}
	// Force the metadata update to fail after SQLite has inserted the new
	// version into the attached file. Both files must roll back together.
	if _, err := s.db.ExecContext(ctx, `CREATE TRIGGER fail_retention BEFORE UPDATE OF retained ON sync_runs WHEN NEW.retained=0 BEGIN SELECT RAISE(ABORT,'injected failure'); END;`); err != nil {
		t.Fatal(err)
	}
	publish(0, "injected failure")
	for _, v := range []int64{1, 30} {
		if _, err := other.Snapshot(ctx, info, v); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.db.ExecContext(ctx, "DROP TRIGGER fail_retention"); err != nil {
		t.Fatal(err)
	}
	publish(31, "") // the failed insert left no orphan
	history, err := other.SyncHistory(ctx, info.Sync)
	if err != nil || len(history) != 32 || history[0].Version != 31 || history[1].Status != "failed" || history[31].Retained {
		t.Fatalf("wrong history: %v %v", history, err)
	}
	count := 0
	for _, r := range history {
		if r.Retained {
			count++
		}
	}
	if count != 30 {
		t.Fatalf("retained %d versions", count)
	}
	// A broken local copy must not silently turn into a successful empty read.
	path, err := s.dataFile(info.Connection, info.Sync, false)
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, "UPDATE versions SET data=? WHERE version=31", []byte(`{"items":[]}`)); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Snapshot(ctx, info, 0); err == nil || !strings.Contains(err.Error(), "verify") {
		t.Fatalf("unexpected read: %v", err)
	}
}

// A read of an older version must allow SQLite to recover a hot rollback
// journal. Force uncommitted pages to disk and exit without closing the DB.
func TestInterruptedPublication(t *testing.T) {
	ctx := t.Context()
	if os.Getenv("DIPPER_TEST_SPILL") == "yes" {
		db, err := sql.Open("sqlite", "versions.db")
		if err != nil {
			t.Fatal(err)
		}
		_, err = db.ExecContext(ctx, `PRAGMA cache_size=4; PRAGMA cache_spill=ON;
 BEGIN IMMEDIATE; UPDATE versions SET data=zeroblob(1048576) WHERE version=1;`)
		if err != nil {
			t.Fatal(err)
		}
		os.Exit(21)
	}
	dir := t.TempDir()
	s := testStore(t, dir)
	info := dataset.Info{Sync: "daily", Connection: "source", Collection: "items", Key: []string{"name"}}
	snapshot, err := dataset.Select(info, []byte(`{"items":[{"name":"A"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	run, err := s.BeginSync(ctx, info.Sync)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := run.Publish(ctx, snapshot, 1); err != nil {
		t.Fatal(err)
	}
	if err := run.Close("publishing"); err != nil {
		t.Fatal(err)
	}
	path, err := s.dataFile(info.Connection, info.Sync, false)
	if err != nil {
		t.Fatal(err)
	}
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, binary, "-test.run=^TestInterruptedPublication$") //nolint:gosec // same test binary
	cmd.Dir = filepath.Dir(path)
	cmd.Env = []string{"DIPPER_TEST_SPILL=yes"}
	output, err := cmd.CombinedOutput()
	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.ExitCode() != 21 {
		t.Fatalf("spill subprocess: %v %s", err, output)
	}
	journal := path + "-journal"
	if fi, err := os.Stat(journal); err != nil || fi.Size() < 512 {
		t.Fatalf("missing hot journal: %v", err)
	}
	got, err := s.Snapshot(ctx, info, 1)
	if err != nil || string(got.Data) != string(snapshot.Data) {
		t.Fatalf("read after interruption: %v", err)
	}
	if _, err := os.Stat(journal); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("journal left after recovery: %v", err)
	}
}

func TestRefreshLock(t *testing.T) {
	ctx, dir := t.Context(), t.TempDir()
	s, other := testStore(t, dir), testStore(t, dir)
	first, err := s.BeginSync(ctx, "one")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.BeginSync(ctx, "one"); err == nil || !strings.Contains(err.Error(), "already running") {
		t.Fatalf("second writer: %v", err)
	}
	next, err := other.BeginSync(ctx, "two")
	if err != nil {
		t.Fatal(err)
	}
	if err := next.Close("validation"); err != nil {
		t.Fatal(err)
	}
	// Simulate losing the lock on process exit without recording a result.
	if err := first.lock.Close(); err != nil {
		t.Fatal(err)
	}
	retry, err := other.BeginSync(ctx, "one")
	if err != nil {
		t.Fatal(err)
	}
	if err := retry.Close("validation"); err != nil {
		t.Fatal(err)
	}
	history, err := s.SyncHistory(ctx, "one")
	if err != nil || len(history) != 2 || history[0].Status != "failed" || history[1].Status != "interrupted" {
		t.Fatalf("wrong history: %v %v", history, err)
	}
}
