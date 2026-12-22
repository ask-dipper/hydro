package cli

import (
	"bytes"
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/ask-dipper/dipper/internal/dataset"
	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/model"
	"github.com/ask-dipper/dipper/internal/workspace"
)

// A calculation owns its cached answers. Nothing survives the command or is
// reused for the independent check at approval.
type calculation struct {
	env      Env
	readings map[workspace.Input]reading
	reports  map[string]modelReport
	python   model.Python
}

type calculationUse int

const (
	routineModel calculationUse = iota
	reportModel
	trustedReport
)

// Check the whole chain before any read or access prompt. Replacing even a
// distant SQL input with Python must never silently start a local program.
func pythonModels(steps []workspace.Step) string {
	var names []string
	for _, step := range steps {
		if step.Program.Python {
			names = append(names, step.Name)
		}
	}
	return strings.Join(names, ", ")
}

func pythonRoutineError(scripts string) error {
	return fmt.Errorf("routines cannot use Python models (%s); use SQL for a result that can be rechecked on approval", scripts)
}

func (e Env) calculate(ctx context.Context, name string, use calculationUse) (modelReport, error) {
	w := workspace.Workspace{Dir: e.Dir}
	steps, err := w.Calculation(ctx, name)
	if err != nil {
		return modelReport{}, err
	}
	run := calculation{env: e, readings: map[workspace.Input]reading{}, reports: map[string]modelReport{}}
	if scripts := pythonModels(steps); scripts != "" {
		switch use {
		case trustedReport:
			run.python, err = model.FindPython()
			if err != nil {
				return modelReport{}, err
			}
			_, _ = fmt.Fprintf(e.Stderr, "Running local Python (%s) as you. It is not sandboxed.\n", scripts)
		case reportModel:
			return modelReport{}, fmt.Errorf("model %s uses local Python (%s). Review the code first. If you trust it, run dipper model %s --allow-python", name, scripts, name)
		default:
			return modelReport{}, pythonRoutineError(scripts)
		}
	}
	for _, step := range steps {
		report, err := run.compute(ctx, step)
		if err != nil {
			if step.Name == name {
				return modelReport{}, err
			}
			return modelReport{}, fmt.Errorf("model %s: %w", step.Name, err)
		}
		run.reports[step.Name] = report
	}
	if err := run.recheck(steps); err != nil {
		return modelReport{}, err
	}
	for _, step := range steps {
		if err := step.Verify(w); err != nil {
			return modelReport{}, err
		}
	}
	return run.reports[name], nil
}

func (c calculation) compute(ctx context.Context, step workspace.Step) (modelReport, error) {
	def, program := step.Definition, step.Program
	report := modelReport{Model: step.Name, Description: def.Description, Revision: step.Revision}
	// Don't retain copies of the input rows in the plan after this step.
	program.Inputs = maps.Clone(program.Inputs)
	for _, name := range slices.Sorted(maps.Keys(def.Inputs)) {
		source, rows, err := c.table(ctx, def.Inputs[name])
		if err != nil {
			return modelReport{}, fmt.Errorf("input %s: %w", name, err)
		}
		source.Table = name
		table := program.Inputs[name]
		table.Rows = rows
		program.Inputs[name] = table
		report.Inputs = append(report.Inputs, source)
	}
	var rows []item.Item
	var err error
	if program.Python {
		report.Engine = "python3"
		rows, err = c.python.Run(ctx, program)
	} else {
		rows, err = program.Run(ctx)
	}
	if err != nil {
		return modelReport{}, err
	}
	for i, source := range report.Inputs {
		digest, err := program.Inputs[source.Table].Fingerprint()
		if err != nil {
			return modelReport{}, err
		}
		report.Inputs[i].digest = digest
	}
	report.ComputedAt = time.Now().UTC()
	report.Data = rows
	return report, nil
}

func (c calculation) table(ctx context.Context, input workspace.ModelSource) (modelSource, []item.Item, error) {
	if input.Model != "" {
		child := c.reports[input.Model]
		return modelSource{Calculation: &child.modelDetails}, child.Data, nil
	}
	result, ok := c.readings[input.Input]
	if !ok {
		var err error
		result, err = c.env.modelReading(ctx, input.Input)
		if err != nil {
			return modelSource{}, nil, err
		}
		c.readings[input.Input] = result
	}
	source := result.source
	if input.Collection != "" {
		source.Collection = input.Collection
	}
	rows, err := dataset.Rows(result.data, source.Collection)
	return source, rows, err
}

// Check the original reads after the *last* calculation, including sources
// used only by a child. A slow later read can outlive an earlier permission,
// version or freshness check.
func (c calculation) recheck(steps []workspace.Step) error {
	for input, result := range c.readings {
		fresh, err := result.recheck()
		if err != nil {
			return fmt.Errorf("input from %s: %w", result.source.Connection, err)
		}
		if fresh == nil || bytes.Equal(result.data, fresh) {
			continue
		}
		for _, step := range steps {
			if err := c.reports[step.Name].checkFields(step.Definition, input, fresh); err != nil {
				return err
			}
		}
	}
	return nil
}
