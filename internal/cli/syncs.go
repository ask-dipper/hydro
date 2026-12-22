package cli

import (
	"context"
	"errors"
	"fmt"
	"slices"

	"github.com/ask-dipper/dipper/internal/state"
	"github.com/ask-dipper/dipper/internal/workspace"
)

func (e Env) syncs(ctx context.Context, args []string) int {
	if len(args) > 1 {
		return e.misused("Use dipper syncs [name]")
	}
	return e.result(e.withState(ctx, func(store *state.Store) error {
		if len(args) == 1 {
			var runs []state.Run
			if store != nil {
				var err error
				runs, err = store.SyncHistory(ctx, args[0])
				if err != nil {
					return err
				}
			}
			if len(runs) == 0 {
				return fmt.Errorf("no attempts recorded for %s", args[0])
			}
			for _, r := range runs {
				e.printf("Attempt %d  %s  %s", r.ID, displayTime(r.StartedAt), r.Status)
				if r.Version > 0 {
					label := "retained"
					if !r.Retained {
						label = "expired"
					}
					e.printf("  version %d (%s)  %d records  %s", r.Version, label, r.Info.Rows, r.Info.Connection)
					if r.Info.DateField != "" {
						e.printf("  %s to %s (end excluded, %s)", r.Info.From, r.Info.To, r.Info.TimeZone)
					}
				} else if r.Stage != "" {
					e.printf("  %s", r.Stage)
				}
				e.printf("\n")
			}
			return nil
		}
		names, err := (workspace.Workspace{Dir: e.Dir}).SyncNames()
		if err != nil {
			return err
		}
		if store != nil {
			past, err := store.SyncNames(ctx)
			if err != nil {
				return err
			}
			names = append(names, past...)
			slices.Sort(names)
			names = slices.Compact(names)
		}
		if len(names) == 0 {
			e.printf("No syncs in this folder.\n")
			return nil
		}
		e.printf("NAME  LAST ATTEMPT  LAST SUCCESS\n")
		for _, name := range names {
			attempt, success := "none", "none"
			if store != nil {
				latest, err := store.LatestSync(ctx, name, false)
				if err == nil {
					attempt = latest.Status + " " + displayTime(latest.StartedAt)
				} else if !errors.Is(err, state.ErrNotFound) {
					return err
				}
				good, err := store.LatestSync(ctx, name, true)
				if err == nil {
					success = fmt.Sprintf("version %d, %s", good.Version, displayTime(good.EndedAt))
				} else if !errors.Is(err, state.ErrNotFound) {
					return err
				}
			}
			e.printf("%s  %s  %s\n", name, attempt, success)
		}
		return nil
	}))
}
