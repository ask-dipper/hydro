package state

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/ask-dipper/dipper/internal/item"
)

const followUpSchema = `CREATE TABLE follow_ups (
 proposal_id INTEGER NOT NULL REFERENCES proposals(id),
 number INTEGER NOT NULL,
 reported_at TEXT NOT NULL,
 reported_by TEXT NOT NULL,
 actual TEXT NOT NULL,
 source TEXT NOT NULL,
 PRIMARY KEY(proposal_id,number)
) STRICT;
PRAGMA user_version=8;`

// FollowUp is someone's report about what happened after a completed
// change. Its content never determines whether the change was made.
type FollowUp struct {
	Number                                 int64
	ReportedAt, ReportedBy, Actual, Source string
	Lesson                                 Lesson
}

// Validate rejects empty or ambiguous reports before recording them.
func (f FollowUp) Validate() error {
	if !reportText(f.Actual) {
		return errors.New("give --actual a visible single line of up to 2000 characters")
	}
	if f.Source != "" && !reportText(f.Source) {
		return errors.New("give --source a visible single line of up to 2000 characters")
	}
	return nil
}

func reportText(s string) bool {
	return utf8.ValidString(s) && utf8.RuneCountInString(s) <= 2000 && strings.IndexFunc(s, item.Invisible) < 0 && item.Identity(s) != ""
}

// AwaitingReport identifies a completed change that hasn't been followed up.
type AwaitingReport struct {
	ID                                       int64
	Routine, Action, Name, Expected, EndedAt string
}

// AwaitingReports lists only completed changes with no reports, oldest first.
func (s *Store) AwaitingReports(ctx context.Context) (out []AwaitingReport, err error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id,routine,action,name,expected,ended_at FROM proposals
 WHERE status=? AND NOT EXISTS(SELECT 1 FROM follow_ups WHERE proposal_id=proposals.id)
 ORDER BY julianday(ended_at),id`, Done)
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	for rows.Next() {
		var r AwaitingReport
		if err := rows.Scan(&r.ID, &r.Routine, &r.Action, &r.Name, &r.Expected, &r.EndedAt); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// Report appends a new observation, even if it contradicts an older one.
// Retrying the latest identical report from the same account is a no-op.
func (s *Store) Report(ctx context.Context, id int64, f FollowUp) (bool, error) {
	if err := f.Validate(); err != nil {
		return false, err
	}
	if f.ReportedBy == "" {
		return false, errors.New("missing reporting account")
	}
	added := false
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		var status Status
		err := tx.QueryRowContext(ctx, `SELECT status FROM proposals WHERE id=?`, id).Scan(&status)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if status != Done {
			return fmt.Errorf("only completed changes can be followed up; #%d is %s", id, status)
		}
		var last FollowUp
		err = tx.QueryRowContext(ctx, `SELECT number,reported_by,actual,source FROM follow_ups WHERE proposal_id=? ORDER BY number DESC LIMIT 1`, id).Scan(&last.Number, &last.ReportedBy, &last.Actual, &last.Source)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if last.ReportedBy == f.ReportedBy && last.Actual == f.Actual && last.Source == f.Source {
			return nil
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO follow_ups(proposal_id,number,reported_at,reported_by,actual,source) VALUES(?,?,?,?,?,?)`, id, last.Number+1, now(), f.ReportedBy, f.Actual, f.Source)
		added = err == nil
		return err
	})
	return added && err == nil, err
}

func (s *Store) reports(ctx context.Context, id int64) (out []FollowUp, err error) {
	rows, err := s.db.QueryContext(ctx, `SELECT f.number,f.reported_at,f.reported_by,f.actual,f.source,coalesce(l.body,''),coalesce(l.accepted_at,''),coalesce(l.accepted_by,''),coalesce(l.retired_at,''),coalesce(l.retired_by,'')
 FROM follow_ups f LEFT JOIN lessons l ON f.proposal_id=l.proposal_id AND f.number=l.report WHERE f.proposal_id=? ORDER BY f.number`, id)
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	for rows.Next() {
		var f FollowUp
		if err := rows.Scan(&f.Number, &f.ReportedAt, &f.ReportedBy, &f.Actual, &f.Source, &f.Lesson.Text, &f.Lesson.AcceptedAt, &f.Lesson.AcceptedBy, &f.Lesson.RetiredAt, &f.Lesson.RetiredBy); err != nil {
			return nil, err
		}
		if f.Lesson.Text != "" {
			f.Lesson.From = id
			f.Lesson.Report = f.Number
		}
		out = append(out, f)
	}
	return out, rows.Err()
}
