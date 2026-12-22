package state

import (
	"errors"
	"testing"

	"github.com/ask-dipper/dipper/internal/query"
)

func fileRun(t *testing.T, s *Store, input query.Evidence) []Proposal {
	t.Helper()
	rows, err := s.Suggest(t.Context(), "adjust", input, []Proposal{{Name: "one", Target: "file#list"}, {Name: "two", Target: "file#list"}})
	if err != nil || len(rows) != 2 {
		t.Fatalf("suggest: %+v %v", rows, err)
	}
	return rows
}

func TestConfirmedFileBatch(t *testing.T) {
	for _, outcome := range []string{"done", "failed", "recovered", "uncertain", "rerun"} {
		t.Run(outcome, func(t *testing.T) {
			ctx := t.Context()
			s, err := Open(ctx, t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = s.Close() }()
			original := query.Evidence{Name: "data", File: true, Digest: "before"}
			changed := original
			changed.Digest = "after"
			rows := fileRun(t, s, original)
			first, second := rows[0].ID, rows[1].ID
			if err := s.Start(ctx, first, "me", Attempt{FileInput: original, Destination: "file", Receipt: "r"}, nil); err != nil {
				t.Fatal(err)
			}
			if err := s.TrackFileEdit(ctx, first, "other", "before", "after"); err == nil {
				t.Fatal("wrong receipt accepted")
			}
			if err := s.TrackFileEdit(ctx, first, "r", "edited", "after"); err == nil {
				t.Fatal("changed base accepted")
			}
			if err := s.TrackFileEdit(ctx, first, "r", "before", "after"); err != nil {
				t.Fatal(err)
			}
			if err := s.TrackFileEdit(ctx, first, "r", "before", "replacement"); err == nil {
				t.Fatal("overwrote a staged edit")
			}
			switch outcome {
			case "done":
				err = s.Finish(ctx, first, nil)
			case "recovered":
				err = s.Resolve(ctx, first, true, "confirmed", "me")
			case "failed":
				err = s.Finish(ctx, first, errors.New("stopped"))
			case "rerun":
				// A new run overlaps delivery. Its otherwise identical second
				// proposal has the same number but belongs to a different batch.
				again := fileRun(t, s, original)
				if again[1].ID != second {
					t.Fatal("changed identical proposal number")
				}
				err = s.Finish(ctx, first, nil)
			}
			if err != nil {
				t.Fatal(err)
			}
			p, err := s.Get(ctx, second)
			if err != nil || p.Input.Digest != "before" {
				t.Fatalf("changed original reading: %+v %v", p, err)
			}
			updated := outcome == "done" || outcome == "recovered"
			if (p.Follows == first) != updated {
				t.Fatalf("unexpected peer %d", p.Follows)
			}
			if err := s.Start(ctx, second, "me", Attempt{FileInput: changed, Destination: "file"}, nil); err == nil {
				t.Fatal("accepted an unshown or unconfirmed change")
			}
			if updated {
				if err := s.Start(ctx, second, "me", Attempt{FileInput: changed, Destination: "file", Follows: first}, nil); err != nil {
					t.Fatal(err)
				}
			}
		})
	}
}
