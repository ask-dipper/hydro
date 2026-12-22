package state

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"
)

const lessonSchema = `ALTER TABLE proposals ADD COLUMN advice TEXT NOT NULL DEFAULT '';
CREATE TABLE lessons (
 proposal_id INTEGER NOT NULL,
 report INTEGER NOT NULL,
 body TEXT NOT NULL,
 accepted_at TEXT NOT NULL,
 accepted_by TEXT NOT NULL,
 retired_at TEXT,
 retired_by TEXT,
 PRIMARY KEY(proposal_id,report),
 FOREIGN KEY(proposal_id,report) REFERENCES follow_ups(proposal_id,number)
) STRICT;
PRAGMA user_version=10;`

// Advice is an immutable snapshot of one reminder shown with a proposal.
// It is deliberately separate from the script input, change and limits.
type Advice struct {
	From, Report int64
	Text         string
}

// Lesson records when someone accepted or retired advice for a report.
type Lesson struct {
	Advice
	AcceptedBy, AcceptedAt, RetiredBy, RetiredAt string
}

// Reminder identifies the exact item an active lesson is about. Aliases
// and different routines can reach the same list with the same key.
type Reminder struct {
	Lesson
	Target, Key, Name string
}

// Draft uses the latest report verbatim, with no judgement about what
// caused the observation. A person may supply a shorter lesson instead.
func (r Record) Draft(text string) (Advice, error) {
	if r.Status != Done || len(r.Reports) == 0 {
		return Advice{}, fmt.Errorf("record a follow-up first with dipper follow-up %d --actual \"what you saw\"", r.ID)
	}
	if err := lessonTarget(r.Target, r.Key, r.Attempt.Destination); err != nil {
		return Advice{}, err
	}
	f := r.Reports[len(r.Reports)-1]
	if text == "" {
		text = fmt.Sprintf("Expected: %s. Reported: %s", strings.TrimRight(r.Expected, ". "), f.Actual)
	}
	if !reportText(text) {
		return Advice{}, errors.New("use --text to give the lesson a single visible line of up to 2000 characters")
	}
	return Advice{From: r.ID, Report: f.Number, Text: text}, nil
}

func lessonTarget(target, key, destination string) error {
	// An early record might not prove which key was used, or where an
	// ambiguous file#list target was split. Never share advice by guessing.
	ambiguous := false
	if strings.Count(target, "#") > 1 {
		prefix := target[:strings.LastIndex(target, "#")]
		ambiguous = destination == "" || prefix != "json-file:"+destination
	}
	if key == "" || target == "" || ambiguous {
		return errors.New("the original record does not identify the item unambiguously")
	}
	return nil
}

// AcceptLesson binds the exact text to a specific report. Check the report
// under the write lock, so a concurrent correction cannot inherit consent.
func (s *Store) AcceptLesson(ctx context.Context, a Advice, by string) error {
	if !reportText(a.Text) || by == "" {
		return errors.New("a lesson needs text and a local account")
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		var latest int64
		var target, key, destination string
		err := tx.QueryRowContext(ctx, `SELECT p.target,p.item_key,p.destination,f.number FROM proposals p
 JOIN follow_ups f ON f.proposal_id=p.id WHERE p.id=? AND p.status=? ORDER BY f.number DESC LIMIT 1`, a.From, Done).Scan(&target, &key, &destination, &latest)
		if errors.Is(err, sql.ErrNoRows) {
			return errors.New("a lesson needs a report about a completed change")
		}
		if err != nil {
			return err
		}
		if err := lessonTarget(target, key, destination); err != nil {
			return err
		}
		if latest != a.Report {
			return fmt.Errorf("report %d is not the latest. Review dipper lesson %d again", a.Report, a.From)
		}
		result, err := tx.ExecContext(ctx, `INSERT INTO lessons(proposal_id,report,body,accepted_at,accepted_by) VALUES(?,?,?,?,?) ON CONFLICT(proposal_id,report) DO NOTHING`, a.From, a.Report, a.Text, now(), by)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n == 1 {
			return err
		}
		return errors.New("this report already has a lesson; it cannot be overwritten")
	})
}

// RetireLesson stops showing an accepted reminder without deleting history.
func (s *Store) RetireLesson(ctx context.Context, id, report int64, by string) error {
	if by == "" {
		return errors.New("missing local account")
	}
	result, err := s.db.ExecContext(ctx, `UPDATE lessons SET retired_at=?,retired_by=? WHERE proposal_id=? AND report=? AND retired_at IS NULL
 AND NOT EXISTS (SELECT 1 FROM follow_ups WHERE proposal_id=? AND number>?)`, now(), by, id, report, id, report)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n == 1 {
		return err
	}
	return fmt.Errorf("no active lesson for #%d report %d", id, report)
}

// Lessons lists only current reminders. A newer report, even one without
// a lesson, immediately takes the old advice out of circulation.
func (s *Store) Lessons(ctx context.Context) ([]Reminder, error) { return activeLessons(ctx, s.db, "") }

func activeLessons(ctx context.Context, db reader, target string) (out []Reminder, err error) {
	rows, err := db.QueryContext(ctx, `SELECT p.target,p.item_key,p.name,l.proposal_id,l.report,l.body,l.accepted_at,l.accepted_by
 FROM lessons l JOIN proposals p ON p.id=l.proposal_id
 WHERE p.status='done' AND l.retired_at IS NULL AND (?='' OR p.target=?)
 AND NOT EXISTS (SELECT 1 FROM follow_ups f WHERE f.proposal_id=l.proposal_id AND f.number>l.report)
 ORDER BY l.proposal_id,l.report`, target, target)
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	for rows.Next() {
		var r Reminder
		if err := rows.Scan(&r.Target, &r.Key, &r.Name, &r.From, &r.Report, &r.Text, &r.AcceptedAt, &r.AcceptedBy); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

type itemRef struct{ target, key, name string }

func (p Proposal) subject() itemRef { return itemRef{p.Target, p.Key, p.Name} }

func advice(ctx context.Context, tx *sql.Tx, target string) (map[itemRef][]Advice, error) {
	active, err := activeLessons(ctx, tx, target)
	if err != nil {
		return nil, err
	}
	byItem := make(map[itemRef][]Advice)
	for _, r := range active {
		key := itemRef{r.Target, r.Key, r.Name}
		byItem[key] = append(byItem[key], r.Advice)
	}
	return byItem, nil
}

func checkAdvice(ctx context.Context, tx *sql.Tx, p Proposal) error {
	current, err := advice(ctx, tx, p.Target)
	if err != nil {
		return err
	}
	if !slices.Equal(current[p.subject()], p.Advice) {
		return fmt.Errorf("the advice for this item changed. Run dipper %s again before deciding", p.Routine)
	}
	return nil
}
