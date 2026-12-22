package state

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"syscall"

	"github.com/ask-dipper/dipper/internal/dataset"
)

const syncSchema = `CREATE TABLE sync_runs (
 id INTEGER PRIMARY KEY,
 name TEXT NOT NULL,
 started_at TEXT NOT NULL,
 ended_at TEXT,
 status TEXT NOT NULL,
 stage TEXT NOT NULL DEFAULT '',
 version INTEGER NOT NULL DEFAULT 0,
 retained INTEGER NOT NULL DEFAULT 0,
 info TEXT NOT NULL DEFAULT '',
 digest TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE UNIQUE INDEX sync_versions ON sync_runs(name,version) WHERE version>0;
CREATE INDEX sync_attempts ON sync_runs(name,id);
PRAGMA user_version=7;`

var safePart = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)

// Run is one attempt, independent of whether its data is still retained.
type Run struct {
	ID                                      int64
	Name, StartedAt, EndedAt, Status, Stage string
	Version                                 int64
	Retained                                bool
	Info                                    dataset.Info
	digest                                  string
}

const runColumns = `id,name,started_at,coalesce(ended_at,''),status,stage,version,retained,info,digest`

func scanRun(row interface{ Scan(...any) error }) (Run, error) {
	var r Run
	var raw string
	err := row.Scan(&r.ID, &r.Name, &r.StartedAt, &r.EndedAt, &r.Status, &r.Stage, &r.Version, &r.Retained, &raw, &r.digest)
	if errors.Is(err, sql.ErrNoRows) {
		return r, ErrNotFound
	}
	if r.Status == "running" {
		r.Status = "unfinished"
	}
	if err == nil && r.Version != 0 {
		if json.Unmarshal([]byte(raw), &r.Info) != nil || r.Info.Sync != r.Name || r.Info.Version != r.Version {
			return r, errors.New("invalid data version record")
		}
	}
	return r, err
}

// SyncHistory lists attempts, including failures and expired versions.
func (s *Store) SyncHistory(ctx context.Context, name string) (out []Run, err error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+runColumns+` FROM sync_runs WHERE name=? ORDER BY id DESC`, name)
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	for rows.Next() {
		r, err := scanRun(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// SyncNames includes old names whose definitions are no longer present.
func (s *Store) SyncNames(ctx context.Context) (out []string, err error) {
	rows, err := s.db.QueryContext(ctx, "SELECT DISTINCT name FROM sync_runs")
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		out = append(out, name)
	}
	return out, rows.Err()
}

// LatestSync returns the latest attempt or the latest success. A failed
// attempt never becomes a successful version.
func (s *Store) LatestSync(ctx context.Context, name string, success bool) (Run, error) {
	return scanRun(s.db.QueryRowContext(ctx, `SELECT `+runColumns+` FROM sync_runs WHERE name=? AND (?=0 OR status='complete') ORDER BY id DESC LIMIT 1`, name, success))
}

// Refresh holds an exclusive lock for one sync while reading its source.
// Other syncs, approvals and reads don't wait for its network or file I/O.
type Refresh struct {
	store *Store
	name  string
	id    int64
	lock  *os.File
}

// BeginSync records the attempt before reading any data. A previous process
// holding this lock cannot still be publishing a version.
func (s *Store) BeginSync(ctx context.Context, name string) (*Refresh, error) {
	if !safePart.MatchString(name) {
		return nil, errors.New("invalid sync name")
	}
	lock, err := os.OpenFile(filepath.Join(s.folder, "sync-"+name+".lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		if errors.Is(err, syscall.EWOULDBLOCK) {
			err = fmt.Errorf("sync %s is already running", name)
		}
		return nil, errors.Join(err, lock.Close())
	}
	refresh := &Refresh{store: s, name: name, lock: lock}
	err = s.transaction(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `UPDATE sync_runs SET status='interrupted',ended_at=? WHERE name=? AND status='running'`, now(), name); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, `INSERT INTO sync_runs(name,started_at,status) VALUES(?,?,'running')`, name, now())
		if err != nil {
			return err
		}
		refresh.id, err = res.LastInsertId()
		return err
	})
	if err != nil {
		return nil, errors.Join(err, lock.Close())
	}
	return refresh, nil
}

// Close records a failed stage only if publication did not complete. Stage is
// a fixed label, never an error message that might quote the source data.
func (r *Refresh) Close(stage string) error {
	_, err := r.store.db.ExecContext(context.Background(), `UPDATE sync_runs SET status='failed',ended_at=?,stage=? WHERE id=? AND status='running'`, now(), stage, r.id)
	return errors.Join(err, r.lock.Close())
}
