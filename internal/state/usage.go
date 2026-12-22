package state

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/limits"
)

// Usage returns the current commitments for an advisory suggestion. The
// authoritative check uses the same calculation inside Start's transaction.
func (s *Store) Usage(ctx context.Context, target string, rules limits.Totals) (limits.Usage, error) {
	return usage(ctx, s.db, target, rules, time.Now().UTC())
}

type reader interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func usage(ctx context.Context, db reader, target string, rules limits.Totals, at time.Time) (used limits.Usage, err error) {
	if len(rules) == 0 {
		return nil, nil
	}
	// Include the full first UTC date in SQL, then compare exact instants in Go.
	// Earlier releases wrote timestamps with different subsecond precision.
	rows, err := db.QueryContext(ctx, `SELECT id,decided_at,status,before,set_to FROM proposals
 WHERE target=? AND (status=? OR (status=? AND (decided_at IS NULL OR decided_at>=?))) ORDER BY id`, target, Sending, Done, rules.Since(at).UTC().Format(time.DateOnly))
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, rows.Close()) }()
	used = rules.At(at)
	for rows.Next() {
		var id int64
		var approved, before, set string
		var status Status
		if err := rows.Scan(&id, &approved, &status, &before, &set); err != nil {
			return nil, err
		}
		when, err := time.Parse(time.RFC3339, approved)
		if err != nil {
			return nil, fmt.Errorf("can't verify the approval time for #%d", id)
		}
		fields, err := resultingFields(before, set)
		if err != nil {
			return nil, fmt.Errorf("can't verify the values for #%d", id)
		}
		used.Count(id, when, status == Sending, fields)
	}
	return used, rows.Err()
}

func resultingFields(before, set string) (item.Item, error) {
	var prior, changes item.Item
	if before != "" {
		if err := item.Decode([]byte(before), &prior); err != nil {
			return nil, err
		}
	}
	if err := item.Decode([]byte(set), &changes); err != nil {
		return nil, err
	}
	return prior.With(changes), nil
}
