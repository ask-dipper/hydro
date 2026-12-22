package cli

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/ask-dipper/dipper/internal/state"
)

func reference(id int64, status state.Status) string {
	if status == state.Blocked {
		return fmt.Sprintf("B%d", id)
	}
	return fmt.Sprintf("#%d", id)
}

func resultLabel(status state.Status) string {
	switch status {
	case state.Sending:
		return "Unknown"
	case state.Done:
		return "Made"
	case state.Failed:
		return "Failed"
	case state.Rejected:
		return "Rejected"
	case state.Replaced:
		return "Replaced"
	case state.Blocked:
		return "Blocked"
	case state.Waiting:
		return "Waiting"
	default:
		return string(status)
	}
}

func displayTime(value string) string {
	t, err := time.Parse(time.RFC3339, value)
	if err != nil {
		return value
	}
	return t.UTC().Format("2006-01-02 15:04:05 UTC")
}

const historyUsage = "Use dipper history to list everything, or dipper history 2 or dipper history B1 for one entry."

func (e Env) history(ctx context.Context, args []string) int {
	if len(args) == 0 {
		return e.result(e.withState(ctx, func(store *state.Store) error {
			var entries []state.Entry
			if store != nil {
				var err error
				entries, err = store.History(ctx)
				if err != nil {
					return err
				}
			}
			if len(entries) == 0 {
				e.printf("No history in this folder yet.\n")
				return nil
			}
			for _, entry := range entries {
				e.printf("%s  %s  %s (%s)  %s  %s\n", reference(entry.ID, entry.Status), resultLabel(entry.Status), entry.Name, entry.Action, entry.Routine, displayTime(entry.CreatedAt))
			}
			e.printf("Use dipper history with a number for details. B means blocked and cannot be approved.\n")
			return nil
		}))
	}
	ref, block := strings.CutPrefix(args[0], "B")
	id, err := strconv.ParseInt(ref, 10, 64)
	if len(args) != 1 || err != nil || id <= 0 || ref != strconv.FormatInt(id, 10) {
		return e.misused(historyUsage)
	}
	return e.result(e.withState(ctx, func(store *state.Store) error {
		missing := fmt.Errorf("no history entry %s in this folder", args[0])
		if store == nil {
			return missing
		}
		r, err := store.Record(ctx, id, block)
		if errors.Is(err, state.ErrNotFound) {
			return missing
		}
		if err != nil {
			return err
		}
		e.showRecord(r)
		return nil
	}))
}

func (e Env) showApprovalTotals(r state.Record) {
	switch {
	case len(r.ApprovalTotals) > 0:
		for _, line := range r.ApprovalTotals {
			e.printf("  At approval, %s\n", line)
		}
	case r.ApprovalTotals == nil:
		e.printf("  Rolling totals at approval weren't recorded.\n")
	case r.Projection != "":
		e.printf("  No rolling limit applied at approval.\n")
	}
}

func (e Env) showRecord(r state.Record) {
	e.show(r.Proposal)
	e.printf("  Routine: %s\n  Target: %s (%s)\n", r.Routine, r.Target, r.Connection)
	if r.Input.File {
		e.printf("  Input file: %s (%s), read %s\n", r.Input.Account, r.Input.Name, displayTime(r.Input.ObservedAt.Format(time.RFC3339)))
	} else if r.Input.Name != "" {
		e.printf("  Full revision: %s\n", r.Input.Revision)
	}
	e.printf("  Proposed: %s\n", displayTime(r.CreatedAt))
	if r.DecidedAt != "" {
		decision := "Approved"
		if r.Status == state.Rejected {
			decision = "Rejected"
		}
		e.printf("  %s by %s at %s\n", decision, r.DecidedBy, displayTime(r.DecidedAt))
		if r.Status != state.Rejected {
			e.showApprovalTotals(r)
		}
	}
	e.printf("  Result: %s", resultLabel(r.Status))
	if r.CheckedBy != "" {
		e.printf(" (checked by %s at %s)", r.CheckedBy, displayTime(r.EndedAt))
	} else if r.EndedAt != "" {
		e.printf(" at %s", displayTime(r.EndedAt))
	}
	e.printf("\n")
	if r.Comment != "" {
		e.printf("  Because: %s\n", r.Comment)
	}
	switch r.Status {
	case state.Done:
		e.showReports(r)
	case state.Sending:
		e.printf("  The change started, but there is no recorded outcome. Dipper won't send it again. Use dipper check %d.\n", r.ID)
	case state.Replaced:
		if r.Comment == "" {
			e.printf("  This suggestion no longer applies. See dipper approvals for pending decisions.\n")
		}
	case state.Waiting:
		e.printf("  To decide, use dipper approve %d or dipper reject %d.\n", r.ID, r.ID)
	}
}
