package state

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"time"

	"github.com/ask-dipper/dipper/internal/query"

	"github.com/ask-dipper/dipper/internal/dataset"
)

// Rows live in a separate local database. Never follow a link to someone
// else's folder or silently recreate a missing store of older versions.
func (s *Store) dataFile(connection, name string, create bool) (string, error) {
	if !safePart.MatchString(connection) || !safePart.MatchString(name) {
		return "", errors.New("invalid data path")
	}
	dir := s.folder
	for _, part := range []string{"data", connection, name} {
		dir = filepath.Join(dir, part)
		if create {
			if err := os.Mkdir(dir, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
				return "", err
			}
		}
		info, err := os.Lstat(dir)
		if err != nil || !info.IsDir() || info.Mode().Perm()&0o077 != 0 {
			return "", errors.New("expected a private local folder for stored data")
		}
	}
	path := filepath.Join(dir, "versions.db")
	if create {
		file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o600)
		if err == nil {
			if err := file.Close(); err != nil {
				return "", err
			}
		} else if !errors.Is(err, fs.ErrExist) {
			return "", err
		}
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o077 != 0 {
		return "", errors.New("stored versions missing or not private; check .dipper/data")
	}
	return path, nil
}

// ErrDifferentSource prevents unrelated histories from sharing a name.
var ErrDifferentSource = errors.New("the source or selection changed; use a new sync name to keep histories separate")

// Publish commits the new version, retention and the operational record in
// one multi-database transaction. SQLite's atomic commit across files requires
// rollback journals rather than WAL. Only validated, complete data gets here.
func (r *Refresh) Publish(ctx context.Context, snapshot dataset.Snapshot, keep int) (int64, error) {
	s := r.store
	if snapshot.Sync != r.name || keep <= 0 {
		return 0, errors.New("invalid publication settings")
	}
	latest, err := s.LatestSync(ctx, r.name, true)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return 0, err
	}
	if latest.Version > 0 && !latest.Info.SameSource(snapshot.Info) {
		return 0, ErrDifferentSource
	}
	version := latest.Version + 1
	snapshot.Version = version
	body, err := json.Marshal(snapshot.Info)
	if err != nil {
		return 0, err
	}
	path, err := s.dataFile(snapshot.Connection, r.name, version == 1)
	if err != nil {
		return 0, err
	}
	conn, err := s.db.Conn(ctx)
	if err != nil {
		return 0, err
	}
	defer func() { _ = conn.Close() }()
	uri := url.URL{Scheme: "file", Path: path, RawQuery: "mode=rw"}
	if _, err := conn.ExecContext(ctx, `ATTACH DATABASE ? AS copies`, uri.String()); err != nil {
		return 0, err
	}
	defer func() { _, _ = conn.ExecContext(context.Background(), "DETACH DATABASE copies") }()
	for _, statement := range []string{"PRAGMA main.journal_mode", "PRAGMA copies.journal_mode"} {
		var mode string
		if err := conn.QueryRowContext(ctx, statement).Scan(&mode); err != nil || mode != "delete" {
			return 0, errors.New("local sync requires rollback journals for atomic publication")
		}
	}
	if _, err := conn.ExecContext(ctx, `PRAGMA copies.synchronous=FULL;PRAGMA copies.secure_delete=ON;`); err != nil {
		return 0, err
	}
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()
	if version == 1 {
		if _, err := tx.ExecContext(ctx, `CREATE TABLE copies.versions(version INTEGER PRIMARY KEY, data BLOB NOT NULL) STRICT`); err != nil {
			return 0, err
		}
	} else {
		var count int
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM copies.versions WHERE version=?`, latest.Version).Scan(&count); err != nil || count != 1 {
			return 0, errors.New("the previous data version is missing")
		}
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO copies.versions(version,data) VALUES(?,?)`, version, []byte(snapshot.Data)); err != nil {
		return 0, err
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(snapshot.Data))
	result, err := tx.ExecContext(ctx, `UPDATE main.sync_runs SET status='complete',ended_at=?,version=?,retained=1,info=?,digest=? WHERE id=? AND status='running'`, now(), version, string(body), digest, r.id)
	if err != nil {
		return 0, err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return 0, errors.New("the refresh is no longer active")
	}
	cutoff := version - int64(keep)
	if cutoff > 0 {
		if _, err := tx.ExecContext(ctx, `UPDATE main.sync_runs SET retained=0 WHERE name=? AND version<=? AND retained=1`, r.name, cutoff); err != nil {
			return 0, err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM copies.versions WHERE version<=?`, cutoff); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return version, nil
}

// A refresh can commit while a script runs or after the CLI's source
// check. Verify retention, selection and freshness again under the same
// write transaction as the suggestion or the decision.
func checkInput(ctx context.Context, tx *sql.Tx, input query.Evidence) error {
	for _, part := range input.Inputs {
		if err := checkInput(ctx, tx, part.Source); err != nil {
			return fmt.Errorf("input %s: %w", part.Table, err)
		}
	}
	v := input.Stored
	if v.Number == 0 {
		return nil
	}
	var usable bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS(
 SELECT 1 FROM sync_runs WHERE name=? AND version=? AND status='complete' AND retained=1
 AND (?=0 OR id=(SELECT max(id) FROM sync_runs WHERE name=?)))`,
		input.Name, v.Number, v.Latest, input.Name).Scan(&usable)
	if err != nil {
		return err
	}
	if !usable {
		return fmt.Errorf("%s version %d is no longer available or current; run the routine again", input.Name, v.Number)
	}
	return v.Fresh(input.Name, input.ObservedAt, time.Now())
}

// Snapshot reads an authorized version. Zero means the latest attempt must
// have succeeded, never an automatic fallback after a failed refresh.
func (s *Store) Snapshot(ctx context.Context, source dataset.Info, version int64) (dataset.Snapshot, error) {
	var r Run
	var err error
	var empty dataset.Snapshot
	if version == 0 {
		r, err = s.LatestSync(ctx, source.Sync, false)
		if err == nil && r.Status != "complete" {
			return empty, fmt.Errorf("the latest attempt is %s; see dipper syncs %s and choose a successful --version explicitly", r.Status, source.Sync)
		}
	} else {
		r, err = scanRun(s.db.QueryRowContext(ctx, `SELECT `+runColumns+` FROM sync_runs WHERE name=? AND version=?`, source.Sync, version))
	}
	if errors.Is(err, ErrNotFound) {
		return empty, fmt.Errorf("no such version for %s; see dipper syncs %s", source.Sync, source.Sync)
	}
	if err != nil {
		return empty, err
	}
	if !r.Retained {
		return empty, fmt.Errorf("version %d of %s has expired", version, source.Sync)
	}
	if !r.Info.SameSource(source) {
		return empty, errors.New("the current source or selection does not match this version")
	}
	path, err := s.dataFile(source.Connection, source.Sync, false)
	if err != nil {
		return empty, err
	}
	// Do not create a missing store. SQLite may need to roll back a hot
	// journal after an interrupted publication, even to read an old version.
	uri := url.URL{Scheme: "file", Path: path, RawQuery: "mode=rw&_pragma=busy_timeout(5000)&_pragma=query_only(on)"}
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return empty, err
	}
	defer func() { _ = db.Close() }()
	var data []byte
	if err := db.QueryRowContext(ctx, `SELECT data FROM versions WHERE version=?`, r.Version).Scan(&data); err != nil {
		return empty, fmt.Errorf("cannot read version %d of %s: %w", r.Version, source.Sync, err)
	}
	if fmt.Sprintf("%x", sha256.Sum256(data)) != r.digest {
		return empty, errors.New("could not verify the complete stored version")
	}
	return dataset.Snapshot{Info: r.Info, Data: data}, nil
}
