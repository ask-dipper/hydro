// Package state keeps the workspace's record of proposals and what happened to
// them, in .dipper/state.db.
package state

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"time"

	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/limits"
	"github.com/ask-dipper/dipper/internal/query"

	_ "modernc.org/sqlite" // the database driver
)

// Status is where a proposal has got to.
type Status string

// A proposal starts as waiting. Approving it moves it to sending, which is
// saved before the change is attempted, then to done or failed. One left at
// sending was interrupted, so nobody knows whether the change was made.
const (
	Waiting  Status = "waiting"
	Sending  Status = "sending"
	Done     Status = "done"
	Failed   Status = "failed"
	Rejected Status = "rejected"
	Replaced Status = "replaced"
)

// Proposal is a change waiting for a decision, or already decided.
type Proposal struct {
	ID         int64
	Routine    string
	Connection string
	Action     string
	Target     string // which items these are, whatever the connection is called
	Key        string // field used to identify an item
	Name       string // the item
	Before     string // the fields it was decided on, as JSON, or empty if it's new
	Set        string // the fields to set, as JSON
	Summary    string // the change, as shown to the person deciding
	Projection string // the totals when first suggested, not part of the change
	Reason     string
	Expected   string
	Note       string
	Advice     []Advice
	Follows    int64  // last change from the same run applied to this input
	fileDigest string // exact input expected now, including that change
	Input      query.Evidence
	Status     Status
}

// ErrNotFound means there is no proposal with that number.
var ErrNotFound = errors.New("no such proposal")

const schema = `
CREATE TABLE proposals (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	routine    TEXT NOT NULL,
	connection TEXT NOT NULL,
	action     TEXT NOT NULL,
	target     TEXT NOT NULL,
	name       TEXT NOT NULL,
	before     TEXT NOT NULL,
	set_to     TEXT NOT NULL,
	summary    TEXT NOT NULL,
	reason     TEXT NOT NULL,
	expected   TEXT NOT NULL,
	note       TEXT NOT NULL,
	status     TEXT NOT NULL,
	created_at TEXT NOT NULL,
	decided_at TEXT,
	decided_by TEXT,
	comment    TEXT, -- why it was rejected, or how it failed
	ended_at   TEXT
) STRICT;
-- One change at a time to each item, even if two people approve at once.
CREATE UNIQUE INDEX one_sending ON proposals (target, name) WHERE status = 'sending';
PRAGMA user_version = 1;
`

const columns = `id, routine, connection, action, target, item_key, name, before, set_to, summary, reason, expected, note, status, input, projection, advice, file_digest, follows`

// Store is an open state database.
type Store struct {
	db     *sql.DB
	folder string
}

// Exists says whether the workspace has any state yet.
func Exists(dir string) (bool, error) {
	_, err := os.Stat(filepath.Join(dir, ".dipper", "state.db"))
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	return err == nil, err
}

// Open opens the workspace's state, creating it if needed.
func Open(ctx context.Context, dir string) (*Store, error) {
	folder, err := filepath.Abs(filepath.Join(dir, ".dipper"))
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(folder, 0o700); err != nil {
		return nil, err
	}
	if info, err := os.Lstat(folder); err != nil || !info.IsDir() {
		return nil, errors.New("the .dipper folder must be a local directory, not a link")
	}
	for _, file := range []string{".gitignore", "state.db"} {
		info, err := os.Lstat(filepath.Join(folder, file))
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
		if err == nil && !info.Mode().IsRegular() {
			return nil, errors.New("expected regular files for Dipper's local records")
		}
	}
	// State isn't a definition, so it stays out of the workspace's Git history.
	if err := os.WriteFile(filepath.Join(folder, ".gitignore"), []byte("*\n"), 0o600); err != nil {
		return nil, err
	}
	dsn := url.URL{
		Scheme:   "file",
		Path:     filepath.Join(folder, "state.db"),
		RawQuery: "_txlock=immediate&_pragma=busy_timeout(5000)&_pragma=synchronous(full)",
	}
	db, err := sql.Open("sqlite", dsn.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	s := &Store{db: db, folder: folder}
	if err := s.migrate(ctx); err != nil {
		return nil, errors.Join(fmt.Errorf("opening Dipper's records: %w", err), db.Close())
	}
	return s, nil
}

// Close closes the database.
func (s *Store) Close() error { return s.db.Close() }

func (s *Store) migrate(ctx context.Context) error {
	return s.transaction(ctx, func(tx *sql.Tx) error {
		var version int
		if err := tx.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
			return err
		}
		switch version {
		case 0:
			if _, err := tx.ExecContext(ctx, schema); err != nil {
				return err
			}
			fallthrough
		case 1:
			// Old proposals didn't record which field identified the item. Never guess.
			_, err := tx.ExecContext(ctx, `ALTER TABLE proposals ADD COLUMN item_key TEXT NOT NULL DEFAULT '';
 UPDATE proposals SET status='replaced', ended_at=? WHERE status='waiting';
 PRAGMA user_version = 2;`, now())
			if err != nil {
				return err
			}
			fallthrough
		case 2:
			_, err := tx.ExecContext(ctx, `ALTER TABLE proposals ADD COLUMN input TEXT NOT NULL DEFAULT '';
 PRAGMA user_version=3;`)
			if err != nil {
				return err
			}
			fallthrough
		case 3:
			if _, err := tx.ExecContext(ctx, blockSchema); err != nil {
				return err
			}
			fallthrough
		case 4:
			_, err := tx.ExecContext(ctx, `ALTER TABLE proposals ADD COLUMN destination TEXT NOT NULL DEFAULT '';
 ALTER TABLE proposals ADD COLUMN receipt TEXT NOT NULL DEFAULT '';
 ALTER TABLE proposals ADD COLUMN checked_by TEXT NOT NULL DEFAULT '';
 PRAGMA user_version=5;`)
			if err != nil {
				return err
			}
			fallthrough
		case 5:
			_, err := tx.ExecContext(ctx, `ALTER TABLE proposals ADD COLUMN projection TEXT NOT NULL DEFAULT '';
 CREATE INDEX commitments ON proposals(target,status,decided_at);
 PRAGMA user_version=6;`)
			if err != nil {
				return err
			}
			fallthrough
		case 6:
			if _, err := tx.ExecContext(ctx, syncSchema); err != nil {
				return err
			}
			fallthrough
		case 7:
			if _, err := tx.ExecContext(ctx, followUpSchema); err != nil {
				return err
			}
			fallthrough
		case 8:
			// Older proposals allowed # in either part of file#list. If there
			// was more than one, the approval cannot prove the intended split.
			// Preserve every decision and in-flight attempt for recovery.
			_, err := tx.ExecContext(ctx, `UPDATE proposals SET status='replaced',ended_at=?,comment=?
 WHERE status='waiting' AND target GLOB 'json-file:*#*#*';
 PRAGMA user_version=9;`, now(), "The original file and list cannot be distinguished. Run the routine again.")
			if err != nil {
				return err
			}
			fallthrough
		case 9:
			if _, err := tx.ExecContext(ctx, lessonSchema); err != nil {
				return err
			}
			fallthrough
		case 10:
			if _, err := tx.ExecContext(ctx, fileSchema, now()); err != nil {
				return err
			}
			fallthrough
		case 11:
			// Selection metadata now includes the exact fields stored. Don't
			// let an older reader silently ignore these and mix histories.
			if _, err := tx.ExecContext(ctx, "PRAGMA user_version=12;"); err != nil {
				return err
			}
			fallthrough
		case 12:
			// An empty string means the evidence was never recorded. [] means
			// there were no rolling limits when this change was approved.
			_, err := tx.ExecContext(ctx, `ALTER TABLE proposals ADD COLUMN approval_totals TEXT NOT NULL DEFAULT '';
 PRAGMA user_version=13;`)
			return err
		case 13:
			return nil
		default:
			return errors.New("they were made by a newer version of Dipper, so update Dipper first")
		}
	})
}

// A routine can suggest at most one change to each item. Use that
// identity to find the candidate before comparing all its details.
func (p Proposal) candidate() [3]string { return [3]string{p.Routine, p.Target, p.Name} }

func (p Proposal) comparableDetails() Proposal {
	p.ID = 0
	p.Projection = ""
	p.Input = p.expectedInput().Facts()
	p.Follows = 0
	p.fileDigest = ""
	return p
}

// Suggest records the result of a run. The routine's earlier waiting proposals
// are replaced, as are other routines' for the same items. A proposal that
// is unchanged keeps its number.
func (s *Store) Suggest(ctx context.Context, routine string, input query.Evidence, proposals []Proposal, blocks ...Block) ([]Proposal, error) {
	saved := make([]Proposal, 0, len(proposals))
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		// Empty and fully blocked results can replace earlier suggestions too.
		if err := checkInput(ctx, tx, input); err != nil {
			return err
		}
		waiting, err := list(ctx, tx, Waiting)
		if err != nil {
			return err
		}
		byItem, err := advice(ctx, tx, "")
		if err != nil {
			return err
		}
		for i, b := range blocks {
			blocks[i].Advice = byItem[b.subject()]
		}
		same := map[[3]string]Proposal{}
		for _, old := range waiting {
			same[old.candidate()] = old
		}
		keep := map[int64]bool{}
		replacing := map[[2]string]bool{}
		keys := map[string]string{}
		for _, p := range proposals {
			p.Input = input
			p.Advice = byItem[p.subject()]
			p.ID, p.Routine, p.Status = 0, routine, Waiting
			if old, ok := same[p.candidate()]; ok && reflect.DeepEqual(old.comparableDetails(), p.comparableDetails()) {
				// Preserve the original observation time with the original number.
				p = old
			}
			keep[p.ID] = true
			keys[p.Target] = p.Key
			replacing[[2]string{p.Target, item.Identity(p.Name)}] = true
			saved = append(saved, p)
		}
		for _, old := range waiting {
			if key, ok := keys[old.Target]; ok && key != old.Key {
				return fmt.Errorf("proposal #%d identifies items by %q, not %q. Use the same field or reject it first", old.ID, old.Key, key)
			}
			if keep[old.ID] || (old.Routine != routine && !replacing[[2]string{old.Target, item.Identity(old.Name)}]) {
				continue
			}
			if _, err := tx.ExecContext(ctx, `UPDATE proposals SET status = ?, ended_at = ? WHERE id = ?`,
				Replaced, now(), old.ID); err != nil {
				return err
			}
		}
		for i, p := range saved {
			if p.ID != 0 {
				continue
			}
			var evidence string
			if p.Input.Name != "" {
				data, err := json.Marshal(p.Input)
				if err != nil {
					return err
				}
				evidence = string(data)
			}
			reminders, err := json.Marshal(p.Advice)
			if err != nil {
				return err
			}
			result, err := tx.ExecContext(ctx, `INSERT INTO proposals
				(routine, connection, action, target, item_key, name, before, set_to, summary, reason, expected, note, status, created_at, input, projection, advice)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				p.Routine, p.Connection, p.Action, p.Target, p.Key, p.Name, p.Before, p.Set, p.Summary, p.Reason, p.Expected, p.Note, p.Status, now(), evidence, p.Projection, string(reminders))
			if err != nil {
				return err
			}
			if saved[i].ID, err = result.LastInsertId(); err != nil {
				return err
			}
		}
		if input.File && len(saved) > 0 {
			if err := groupFileReads(ctx, tx, routine, input); err != nil {
				return err
			}
		}
		return recordBlocks(ctx, tx, routine, input, blocks)
	})
	return saved, err
}

// Waiting lists the proposals nobody has decided on, oldest first.
func (s *Store) Waiting(ctx context.Context) ([]Proposal, error) {
	var found []Proposal
	err := s.transaction(ctx, func(tx *sql.Tx) (err error) {
		found, err = list(ctx, tx, Waiting)
		return err
	})
	return found, err
}

// Get returns one proposal.
func (s *Store) Get(ctx context.Context, id int64) (Proposal, error) {
	p, err := scan(s.db.QueryRowContext(ctx, `SELECT `+columns+` FROM proposals WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return p, ErrNotFound
	}
	return p, err
}

// Reject says no to a waiting proposal.
func (s *Store) Reject(ctx context.Context, id int64, by, why string) error {
	return s.transaction(ctx, func(tx *sql.Tx) error {
		return decide(ctx, tx, id, Rejected, by, why, time.Now().UTC())
	})
}

// Attempt identifies a destination and the evidence needed to check one write.
type Attempt struct {
	Destination, Receipt string
	FileInput            query.Evidence // fresh reading for approval, never the rows
	Follows              int64          // most recent peer the person was shown
}

// CheckApproval runs the same checks as Start, without recording a decision
// or reserving an amount. The result is only current at the time of the check.
func (s *Store) CheckApproval(ctx context.Context, id int64, attempt Attempt, rules limits.Totals) ([]string, error) {
	var totals []string
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		var err error
		totals, err = checkStart(ctx, tx, id, attempt, rules, time.Now().UTC())
		return err
	})
	return totals, err
}

// Start checks and reserves the amount in the same transaction as the
// decision. Never rely on the result of an earlier CheckApproval.
func (s *Store) Start(ctx context.Context, id int64, by string, attempt Attempt, rules limits.Totals) error {
	return s.transaction(ctx, func(tx *sql.Tx) error {
		at := time.Now().UTC()
		totals, err := checkStart(ctx, tx, id, attempt, rules, at)
		if err != nil {
			return err
		}
		encoded, err := json.Marshal(totals)
		if err != nil {
			return err
		}
		if err := decide(ctx, tx, id, Sending, by, "", at); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE proposals SET destination=?,receipt=?,approval_totals=? WHERE id=?`, attempt.Destination, attempt.Receipt, string(encoded), id)
		return err
	})
}

func checkStart(ctx context.Context, tx *sql.Tx, id int64, attempt Attempt, rules limits.Totals, at time.Time) ([]string, error) {
	p, err := scan(tx.QueryRowContext(ctx, `SELECT `+columns+` FROM proposals WHERE id=?`, id))
	if err != nil {
		return nil, err
	}
	if p.Status != Waiting {
		return nil, errors.New("it isn't waiting any more")
	}
	target, key, name := p.Target, p.Key, p.Name
	// With a different key we can't prove the two items are distinct.
	active, err := list(ctx, tx, Sending)
	if err != nil {
		return nil, err
	}
	for _, other := range active {
		if other.ID != id && other.Target == target && (other.Key != key || item.Identity(other.Name) == item.Identity(name)) {
			return nil, fmt.Errorf("nobody knows yet whether #%d, for the same item, was made, so nothing else can change it", other.ID)
		}
	}
	// Replacing the file for even a different item would destroy the
	// evidence of a previous interrupted rename.
	if attempt.Destination != "" {
		var pending int64
		// Older attempts have no separate path. Match a complete prefix
		// instead of guessing which # separates file and collection.
		err := tx.QueryRowContext(ctx, `SELECT id FROM proposals WHERE status=? AND id<>?
 AND (destination=? OR (destination='' AND instr(target,?)=1)) LIMIT 1`, Sending, id, attempt.Destination, "json-file:"+attempt.Destination+"#").Scan(&pending)
		if err == nil {
			return nil, fmt.Errorf("this file has an unresolved change; use dipper check %d first", pending)
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}
	totals := []string{}
	if len(rules) != 0 {
		used, err := usage(ctx, tx, target, rules, at)
		if err != nil {
			return nil, err
		}
		fields, err := resultingFields(p.Before, p.Set)
		if err != nil {
			return nil, err
		}
		var why []string
		totals, why = used.Check(fields)
		if len(why) > 0 {
			return nil, errors.New(strings.Join(why, ", and "))
		}
	}
	if err := checkInput(ctx, tx, p.Input); err != nil {
		return nil, err
	}
	if p.Input.File && (p.Follows != attempt.Follows || !reflect.DeepEqual(p.expectedInput().Facts(), attempt.FileInput.Facts())) {
		return nil, fmt.Errorf("the input file changed. Run dipper %s again for a fresh suggestion", p.Routine)
	}
	if err := checkAdvice(ctx, tx, p); err != nil {
		return nil, err
	}

	return totals, nil
}

// Finish records how an attempted change ended. A nil failure means it was made.
func (s *Store) Finish(ctx context.Context, id int64, failure error) error {
	status, comment := Done, ""
	if failure != nil {
		status, comment = Failed, failure.Error()
	}
	return s.end(ctx, id, status, comment, "")
}

// Resolve records the outcome of checking an interrupted attempt. It cannot
// approve a pending proposal or overwrite a previous resolution.
func (s *Store) Resolve(ctx context.Context, id int64, made bool, comment, by string) error {
	status := Failed
	if made {
		status = Done
	}
	return s.end(ctx, id, status, comment, by)
}

func (s *Store) end(ctx context.Context, id int64, status Status, comment, by string) error {
	return s.transaction(ctx, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx, `UPDATE proposals SET status=?,comment=?,ended_at=?,checked_by=? WHERE id=? AND status=?`, status, comment, now(), by, id, Sending)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if n != 1 {
			return errors.New("this change has no unresolved attempt")
		}
		if status == Done {
			return advancePeers(ctx, tx, id)
		}
		return nil
	})
}

// decide moves a proposal on from waiting, and fails if it already has been.
func decide(ctx context.Context, tx *sql.Tx, id int64, to Status, by, comment string, at time.Time) error {
	result, err := tx.ExecContext(ctx, `UPDATE proposals SET status = ?, decided_at = ?, decided_by = ?, comment = ?
		WHERE id = ? AND status = ?`, to, at.Format(time.RFC3339Nano), by, comment, id, Waiting)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n == 1 {
		return err
	}
	return errors.New("it isn't waiting any more")
}

func (s *Store) transaction(ctx context.Context, do func(*sql.Tx) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	if err := do(tx); err != nil {
		return errors.Join(err, tx.Rollback())
	}
	return tx.Commit()
}

func list(ctx context.Context, tx *sql.Tx, status Status) (found []Proposal, err error) {
	rows, err := tx.QueryContext(ctx, `SELECT `+columns+` FROM proposals WHERE status = ? ORDER BY id`, status)
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	for rows.Next() {
		p, err := scan(rows)
		if err != nil {
			return nil, err
		}
		found = append(found, p)
	}
	return found, rows.Err()
}

func scan(row interface{ Scan(...any) error }, extra ...any) (Proposal, error) {
	var p Proposal
	var evidence, reminders string
	fields := []any{&p.ID, &p.Routine, &p.Connection, &p.Action, &p.Target, &p.Key, &p.Name, &p.Before, &p.Set, &p.Summary, &p.Reason, &p.Expected, &p.Note, &p.Status, &evidence, &p.Projection, &reminders, &p.fileDigest, &p.Follows}
	err := row.Scan(append(fields, extra...)...)
	if err == nil && reminders != "" && json.Unmarshal([]byte(reminders), &p.Advice) != nil {
		return p, errors.New("cannot verify the recorded advice")
	}
	if err == nil && evidence != "" {
		if json.Unmarshal([]byte(evidence), &p.Input) != nil || p.Input.Name == "" || p.Input.Digest == "" {
			return p, errors.New("cannot verify the recorded input")
		}
	}
	return p, err
}

func now() string { return time.Now().UTC().Format(time.RFC3339Nano) }
