package cli

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/ask-dipper/dipper/connectors"
	"github.com/ask-dipper/dipper/internal/query"
	"github.com/ask-dipper/dipper/internal/routine"
	"github.com/ask-dipper/dipper/internal/workspace"
)

// Keep this check separate from execution. A workspace can be checked before
// its first connection, script, published report or state database exists.
func (e Env) validate(ctx context.Context) error {
	w := workspace.Workspace{Dir: e.Dir}
	v := validator{w}
	var problems []string
	missing := map[string]int{}
	affected := map[int][]string{}
	count := 0
	for _, group := range []struct {
		folder string
		names  func() ([]string, error)
		check  func(context.Context, string) error
	}{
		{"connections", w.ConnectionNames, v.connection},
		{"queries", w.QueryNames, v.question},
		{"syncs", w.SyncNames, v.sync},
		{"models", w.ModelNames, v.model},
		{"routines", w.RoutineNames, v.routine},
	} {
		names, err := group.names()
		if err != nil {
			return err
		}
		for _, name := range names {
			count++
			if err := group.check(ctx, name); err != nil {
				path := group.folder + "/" + name + ".yaml"
				if file, ok := errors.AsType[*fs.PathError](err); ok && errors.Is(err, fs.ErrNotExist) {
					if i, reported := missing[file.Path]; reported {
						affected[i] = append(affected[i], clean(path))
						continue
					}
					missing[file.Path] = len(problems)
					problems = append(problems, "  "+clean(path)+": missing "+clean(file.Path))
					continue
				}
				problems = append(problems, "  "+clean(path)+": "+clean(definitionProblem(path, err)))
			}
		}
	}
	if len(problems) > 0 {
		for i, paths := range affected {
			problems[i] += "\n    Also needed by " + strings.Join(paths, ", ")
		}
		return errors.New("check these workspace definitions:\n" + strings.Join(problems, "\n"))
	}
	if count == 0 {
		return errors.New("no workspace definitions found. Run dipper validate in a folder with connections, queries, syncs, models or routines")
	}
	unit := "definitions"
	if count == 1 {
		unit = "definition"
	}
	e.printf("Checked %d %s. No scripts ran. Data and access were not checked.\n", count, unit)
	return nil
}

// The YAML parser includes source lines in its errors. Show the name of
// an unknown setting and its location, never a copy of the source lines.
func definitionProblem(path string, err error) string {
	detail, remaining, _ := strings.Cut(err.Error(), "\n")
	if detail == path+" has a mistake:" {
		issue, _, _ := strings.Cut(remaining, "\n")
		if strings.HasPrefix(issue, "[") && strings.Contains(issue, "] unknown field ") {
			return issue
		}
		return "check the YAML settings and spelling"
	}
	return strings.TrimPrefix(detail, path+": ")
}

type validator struct{ w workspace.Workspace }

func (v validator) connection(_ context.Context, name string) error {
	kind, err := v.w.ConnectionType(name)
	if err != nil {
		return err
	}
	if kind != "json-file" {
		_, err = querySetup(v.w, name)
		return err
	}
	conn, err := v.w.Connection(name)
	if err != nil {
		return err
	}
	for _, action := range slices.Sorted(maps.Keys(conn.Actions)) {
		if err := v.w.CheckNotes(conn.Actions[action].Notes); err != nil {
			return fmt.Errorf("%s: %w", action, err)
		}
	}
	return nil
}

func (v validator) question(ctx context.Context, name string) error {
	plan, err := loadQuery(v.w, name, "", "")
	if err != nil {
		return err
	}
	if plan.view != "" {
		return plan.validate(ctx, query.Request{}, 0)
	}
	// A person running a saved query can supply a period at the terminal.
	// A routine, sync or model must supply exactly the parameters it needs.
	if setup, ok := plan.setup.(connectors.Setup); ok && setup.ValidateSavedQuery(ctx, plan.text) == nil {
		return nil
	}
	return errors.New("invalid read-only query; check the document, fields and connection permissions")
}

func (q queryPlan) period(ctx context.Context, days workspace.Days) error {
	err := q.validate(ctx, query.Request{}, int(days))
	if err == nil && days != 0 {
		// An accidental match with today's date doesn't make a fixed period
		// usable on every run. Check a second day with the same window.
		probe := query.Request{}.LastDays(time.Now().UTC().AddDate(0, 0, 1), int(days))
		err = q.validate(ctx, probe, 0)
	}
	if err == nil || q.view != "" {
		return err
	}
	if days == 0 && q.validate(ctx, query.Request{}, 1) == nil {
		return fmt.Errorf("query %s needs last_complete_days", q.name)
	}
	if days != 0 && q.validate(ctx, query.Request{}, 0) == nil {
		return fmt.Errorf("query %s does not use last_complete_days", q.name)
	}
	return fmt.Errorf("%s is not a valid read-only query for this connection", q.name)
}

func (v validator) sync(ctx context.Context, name string) error {
	def, err := v.w.Sync(name)
	if err != nil {
		return err
	}
	if def.Reads != "" {
		_, err = v.w.Connection(def.Reads)
		return err
	}
	plan, err := loadQuery(v.w, def.Query, "", "")
	if err != nil {
		return err
	}
	if err := plan.canSync(); err != nil {
		return err
	}
	if def.DateField != "" {
		if err := checkDateField(plan.setup, def); err != nil {
			return err
		}
	}
	return plan.period(ctx, def.LastDays)
}

// Check links to definitions, never the existence or freshness of a saved
// version. Each named definition is also checked in its own right above.
func (v validator) source(ctx context.Context, input workspace.ModelSource) error {
	switch {
	case input.Reads != "":
		_, err := v.w.Connection(input.Reads)
		return err
	case input.Sync != "":
		_, err := v.w.Sync(input.Sync)
		return err
	default:
		plan, err := loadQuery(v.w, input.Query, "", "")
		if err != nil {
			return err
		}
		if err := plan.period(ctx, input.LastDays); err != nil {
			return err
		}
		if views, ok := plan.setup.(connectors.Views); ok && input.Collection != "" {
			if input.Collection != plan.view {
				return fmt.Errorf("use collection %s for this published view", plan.view)
			}
			fields := views.ViewFields(plan.view)
			for _, name := range slices.Sorted(maps.Keys(input.Fields)) {
				have, want := fields[name], input.Fields[name]
				if have != want && have+"?" != want {
					return fmt.Errorf("view %s must provide field %s as %s", plan.view, name, want)
				}
			}
		}
		return nil
	}
}

func (v validator) model(ctx context.Context, name string) error {
	steps, err := v.w.Calculation(ctx, name)
	if err != nil {
		return err
	}
	inputs := steps[len(steps)-1].Definition.Inputs
	for _, table := range slices.Sorted(maps.Keys(inputs)) {
		input := inputs[table]
		if input.Model != "" {
			continue // Calculation has already checked the link.
		}
		if err := v.source(ctx, input); err != nil {
			return fmt.Errorf("input %s: %w", table, err)
		}
	}
	return nil
}

func (v validator) routine(ctx context.Context, name string) error {
	if builtin[name] {
		return fmt.Errorf("%q is already a dipper command; rename the file", name)
	}
	def, err := v.w.Routine(name)
	if err != nil {
		return err
	}
	if _, err := routine.Prepare(v.w, def); err != nil {
		return err
	}
	if err := v.w.CheckNotes(def.Notes); err != nil {
		return err
	}
	if def.Model == "" {
		return v.source(ctx, workspace.ModelSource{Input: def.Input})
	}
	steps, err := v.w.Calculation(ctx, def.Model)
	if err != nil {
		return err
	}
	if scripts := pythonModels(steps); scripts != "" {
		return pythonRoutineError(scripts)
	}
	return nil
}
