package state

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/ask-dipper/dipper/internal/query"
)

// A blocked suggestion never receives an approvable number. Keep its own
// sequence, so recording a refusal cannot change what 'approve 1' means.
const blockSchema = `CREATE TABLE blocks (
 id INTEGER PRIMARY KEY,
 created_at TEXT NOT NULL,
 routine TEXT NOT NULL,
 action TEXT NOT NULL,
 name TEXT NOT NULL,
 details TEXT NOT NULL,
 reason TEXT NOT NULL
) STRICT;
PRAGMA user_version=4;`

// Blocked is terminal. A new run can produce another proposal.
const Blocked Status = "blocked"

// Block is a suggestion refused before the approval step.
type Block struct {
	Proposal
	Because []string
}

func recordBlocks(ctx context.Context, tx *sql.Tx, routine string, input query.Evidence, blocks []Block) error {
	for _, b := range blocks {
		p := b.Proposal
		p.Input = input
		p.Routine, p.Status = routine, Blocked
		detail, err := json.Marshal(p)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO blocks (created_at,routine,action,name,details,reason) VALUES(?,?,?,?,?,?)`, now(), routine, p.Action, p.Name, string(detail), strings.Join(b.Because, "; ")); err != nil {
			return err
		}
	}
	return nil
}

// Entry is the short form of a history record. The ID is local to either
// blocks or proposals, and only the latter can have a decision.
type Entry struct {
	ID                               int64
	CreatedAt, Routine, Action, Name string
	Status                           Status
}

// History lists all recorded suggestions, newest first, without loading their
// bodies or reading any workspace definitions.
func (s *Store) History(ctx context.Context) (out []Entry, err error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id,created_at,routine,action,name,status FROM (
 SELECT id,created_at,routine,action,name,status,0 AS blocked FROM proposals
 UNION ALL SELECT id,created_at,routine,action,name,'blocked',1 FROM blocks
 ) ORDER BY julianday(created_at) DESC, blocked, id DESC`)
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	for rows.Next() {
		var entry Entry
		if err := rows.Scan(&entry.ID, &entry.CreatedAt, &entry.Routine, &entry.Action, &entry.Name, &entry.Status); err != nil {
			return nil, err
		}
		out = append(out, entry)
	}
	return out, rows.Err()
}

// Record is the original proposal and the decisions and outcome recorded for it.
type Record struct {
	Proposal
	CreatedAt, DecidedAt, DecidedBy, EndedAt, Comment string
	Attempt                                           Attempt
	CheckedBy                                         string
	ApprovalTotals                                    []string // nil if never recorded; empty if no rolling limits applied
	Reports                                           []FollowUp
}

// Record loads a proposal as it was presented, even if its routine is gone.
func (s *Store) Record(ctx context.Context, id int64, block bool) (Record, error) {
	var r Record
	var err error
	if block {
		var detail string
		err = s.db.QueryRowContext(ctx, `SELECT created_at,details,reason FROM blocks WHERE id=?`, id).Scan(&r.CreatedAt, &detail, &r.Comment)
		if err == nil {
			err = json.Unmarshal([]byte(detail), &r.Proposal)
			r.ID = id
			r.Status = Blocked
		}
	} else {
		var totals string
		row := s.db.QueryRowContext(ctx, `SELECT `+columns+`, created_at, coalesce(decided_at,''), coalesce(decided_by,''), coalesce(ended_at,''), coalesce(comment,''), destination,receipt,checked_by,approval_totals FROM proposals WHERE id=?`, id)
		r.Proposal, err = scan(row, &r.CreatedAt, &r.DecidedAt, &r.DecidedBy, &r.EndedAt, &r.Comment, &r.Attempt.Destination, &r.Attempt.Receipt, &r.CheckedBy, &totals)
		if err == nil && totals != "" {
			if json.Unmarshal([]byte(totals), &r.ApprovalTotals) != nil || r.ApprovalTotals == nil {
				return r, errors.New("cannot read the recorded approval totals")
			}
		}
	}
	if errors.Is(err, sql.ErrNoRows) {
		return r, ErrNotFound
	}
	if err == nil && r.Status == Done {
		r.Reports, err = s.reports(ctx, id)
	}
	return r, err
}
