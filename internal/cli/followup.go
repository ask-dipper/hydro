package cli

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/ask-dipper/dipper/internal/state"
)

const followUpUsage = `Use dipper follow-up to see completed changes without a report, dipper follow-up 2 to compare reports, or dipper follow-up 2 --actual "what happened" [--source "where you checked"].`

func (e Env) followUp(ctx context.Context, args []string) int {
	if len(args) == 0 {
		return e.result(e.awaitingReports(ctx))
	}
	id, ok := number(args)
	if !ok || args[0] != strconv.FormatInt(id, 10) || len(args)%2 != 1 || len(args) > 5 {
		return e.misused(followUpUsage)
	}
	var report state.FollowUp
	for i := 1; i < len(args); i += 2 {
		value := strings.TrimSpace(args[i+1])
		if value == "" || strings.HasPrefix(value, "--") {
			return e.misused(followUpUsage)
		}
		switch {
		case args[i] == "--actual" && report.Actual == "":
			report.Actual = value
		case args[i] == "--source" && report.Source == "":
			report.Source = value
		default:
			return e.misused(followUpUsage)
		}
	}
	if len(args) > 1 {
		if err := report.Validate(); err != nil {
			return e.misused(err.Error())
		}
		report.ReportedBy = account()
	}
	return e.result(e.withState(ctx, func(store *state.Store) error {
		r, err := completed(ctx, store, id)
		if err != nil {
			return err
		}
		if report.Actual != "" {
			added, err := store.Report(ctx, id, report)
			if err != nil {
				return err
			}
			if added {
				e.printf("Follow-up recorded for #%d.\n", id)
			} else {
				e.printf("That report is already recorded for #%d.\n", id)
			}
			r, err = store.Record(ctx, id, false)
			if err != nil {
				return err
			}
		}
		e.printf("#%d %s (%s), made %s\n", r.ID, r.Name, r.Action, displayTime(r.EndedAt))
		e.printf("  Expected: %s\n", r.Expected)
		e.showReports(r)
		return nil
	}))
}

// Never let a later business observation settle an interrupted action.
func completed(ctx context.Context, store *state.Store, id int64) (state.Record, error) {
	var r state.Record
	err := state.ErrNotFound
	if store != nil {
		r, err = store.Record(ctx, id, false)
	}
	if errors.Is(err, state.ErrNotFound) {
		return r, fmt.Errorf("there is no proposal #%d in this folder", id)
	}
	if err != nil {
		return r, err
	}
	switch r.Status {
	case state.Done:
		return r, nil
	case state.Sending:
		return r, fmt.Errorf("whether #%d was made is unknown. Use dipper check %d first", id, id)
	default:
		return r, fmt.Errorf("only changes that were made can be followed up. #%d: %s", id, resultLabel(r.Status))
	}
}

func (e Env) awaitingReports(ctx context.Context) error {
	return e.withState(ctx, func(store *state.Store) error {
		var pending []state.AwaitingReport
		if store != nil {
			var err error
			pending, err = store.AwaitingReports(ctx)
			if err != nil {
				return err
			}
		}
		if len(pending) == 0 {
			e.printf("No completed changes are waiting for a follow-up.\n")
			return nil
		}
		for _, r := range pending {
			e.printf("#%d %s (%s), made %s by routine %s\n", r.ID, r.Name, r.Action, displayTime(r.EndedAt), r.Routine)
			e.printf("  Expected: %s\n", r.Expected)
		}
		e.printf("When you know what happened, use dipper follow-up %d --actual \"what you saw\".\n", pending[0].ID)
		return nil
	})
}

func (e Env) showReports(r state.Record) {
	if len(r.Reports) == 0 {
		e.printf("  No follow-up yet. Use dipper follow-up %d --actual \"what you saw\".\n", r.ID)
		return
	}
	for i, f := range r.Reports {
		e.printf("  Report %d by %s at %s\n", f.Number, f.ReportedBy, displayTime(f.ReportedAt))
		e.printf("    Actual: %s\n", f.Actual)
		if f.Source != "" {
			e.printf("    Source: %s\n", f.Source)
		}
		if f.Lesson.Text != "" {
			e.showLesson(f.Lesson, i < len(r.Reports)-1)
		}
	}
	e.printf("  Review the lesson for next time: dipper lesson %d\n", r.ID)
}
