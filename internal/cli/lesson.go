package cli

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	"github.com/ask-dipper/dipper/internal/state"
)

const lessonUsage = `Use dipper lesson 2 to review a suggestion. Add --accept <report> [--text "your advice"] or --retire <report>.`

func (e Env) lesson(ctx context.Context, args []string) int {
	id, ok := number(args)
	if !ok || args[0] != strconv.FormatInt(id, 10) || (len(args) != 1 && len(args) != 3 && len(args) != 5) {
		return e.misused(lessonUsage)
	}
	var report int64
	var text, action string
	if len(args) > 1 {
		action = args[1]
		report, ok = number(args[2:])
		if !ok || args[2] != strconv.FormatInt(report, 10) || (action != "--accept" && action != "--retire") {
			return e.misused(lessonUsage)
		}
	}
	if len(args) == 5 {
		text = strings.TrimSpace(args[4])
		if action != "--accept" || args[3] != "--text" || text == "" {
			return e.misused(lessonUsage)
		}
	}
	return e.result(e.withState(ctx, func(store *state.Store) error {
		r, err := completed(ctx, store, id)
		if err != nil {
			return err
		}
		if action == "--retire" {
			if err := store.RetireLesson(ctx, id, report, account()); err != nil {
				return err
			}
			e.printf("Retired the lesson from #%d, report %d. It remains in history.\n", id, report)
			return nil
		}
		if len(r.Reports) == 0 {
			return fmt.Errorf("record a follow-up first with dipper follow-up %d --actual \"what you saw\"", id)
		}
		latest := r.Reports[len(r.Reports)-1]
		if action == "--accept" {
			if report != latest.Number {
				return fmt.Errorf("report %d is not the latest. Review dipper lesson %d again", report, id)
			}
			a, err := r.Draft(text)
			if err != nil {
				return err
			}
			if err := store.AcceptLesson(ctx, a, account()); err != nil {
				return err
			}
			e.printf("Saved advice for %s in this workspace. No limit changed.\n", r.Name)
			e.showAdvice([]state.Advice{a})
			return nil
		}
		e.printf("For future decisions about %s (%s, identified by %s)\n", r.Name, r.Target, r.Key)
		e.printf("  From #%d, report %d by %s at %s\n", id, latest.Number, latest.ReportedBy, displayTime(latest.ReportedAt))
		if latest.Source != "" {
			e.printf("  Source: %s\n", latest.Source)
		}
		if latest.Lesson.Text != "" {
			e.showLesson(latest.Lesson, false)
			if latest.Lesson.RetiredAt == "" {
				e.printf("To stop showing it, use dipper lesson %d --retire %d.\n", id, latest.Number)
			}
			return nil
		}
		draft, err := r.Draft("")
		if err != nil {
			return fmt.Errorf("lesson for #%d, report %d: %w", id, latest.Number, err)
		}
		e.printf("  Suggested: %s\n", draft.Text)
		e.printf("This is advice only. Use dipper lesson %d --accept %d to keep it, or add --text \"your advice\" to use your own words.\n", id, latest.Number)
		return nil
	}))
}

func (e Env) lessons(ctx context.Context) error {
	return e.withState(ctx, func(store *state.Store) error {
		var active []state.Reminder
		if store != nil {
			var err error
			active, err = store.Lessons(ctx)
			if err != nil {
				return err
			}
		}
		if len(active) == 0 {
			e.printf("No active lessons. Use dipper lesson with a completed change's number after a follow-up.\n")
			return nil
		}
		for _, r := range active {
			e.printf("#%d, report %d  %s (%s, identified by %s)\n", r.From, r.Report, r.Name, r.Target, r.Key)
			e.showLesson(r.Lesson, false)
		}
		return nil
	})
}

func (e Env) showLesson(l state.Lesson, superseded bool) {
	e.printf("    Lesson accepted by %s at %s: %s\n", l.AcceptedBy, displayTime(l.AcceptedAt), l.Text)
	switch {
	case l.RetiredAt != "":
		e.printf("    Retired by %s at %s.\n", l.RetiredBy, displayTime(l.RetiredAt))
	case superseded:
		e.printf("    Superseded by a later report.\n")
	}
}

func (e Env) showAdvice(advice []state.Advice) {
	for _, a := range advice {
		e.printf("  Lesson from #%d, report %d: %s\n", a.From, a.Report, a.Text)
	}
}
