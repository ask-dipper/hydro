package workspace

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"

	"github.com/ask-dipper/dipper/internal/model"
)

// Step is one checked calculation. A revision includes the definitions of
// every model it relies on, independent of observation times and row values.
type Step struct {
	Name       string
	Definition Model
	Program    model.Program
	Revision   string
}

// Calculation checks the entire chain before any source is read. A child
// appears once, before every parent that uses it. The final step is the
// requested model.
func (w Workspace) Calculation(ctx context.Context, name string) ([]Step, error) {
	b := builder{workspace: w, ready: map[string]Step{}}
	if err := b.visit(ctx, name, nil); err != nil {
		return nil, err
	}
	if b.python && b.query {
		return nil, errors.New("calculations using Python can only use files and stored versions, including in other models")
	}
	return b.steps, nil
}

type builder struct {
	workspace     Workspace
	ready         map[string]Step
	steps         []Step
	inputs        int
	python, query bool
}

func (b *builder) visit(ctx context.Context, name string, path []string) error {
	if slices.Contains(path, name) {
		return fmt.Errorf("circular model input: %s", strings.Join(append(path, name), " -> "))
	}
	if len(path) >= 8 {
		return errors.New("a model chain can be at most 8 levels deep")
	}
	step, known := b.ready[name]
	if !known {
		def, program, err := b.workspace.Model(name)
		if err != nil {
			return err
		}
		if err := program.Check(ctx); err != nil {
			return fmt.Errorf("model %s: %w", name, err)
		}
		step = Step{Name: name, Definition: def, Program: program}
	}
	// Count references even when work is shared. The report and the decision
	// record show all paths to the underlying inputs.
	b.inputs += len(step.Definition.Inputs)
	if b.inputs > 64 {
		return errors.New("a model can reference at most 64 inputs including nested ones")
	}
	b.python = b.python || step.Program.Python
	description := []any{step.Definition, step.Program.Code}
	for _, table := range slices.Sorted(maps.Keys(step.Definition.Inputs)) {
		spec := step.Definition.Inputs[table]
		b.query = b.query || spec.Query != ""
		if spec.Sync != "" {
			def, err := b.workspace.Sync(spec.Sync)
			if err != nil {
				return fmt.Errorf("model %s, input %s: %w", name, table, err)
			}
			if def.Fields != nil {
				if err := spec.CheckSource("sync "+spec.Sync, def.Fields); err != nil {
					return fmt.Errorf("model %s, input %s: %w", name, table, err)
				}
			}
		}
		if spec.Model == "" {
			continue
		}
		if err := b.visit(ctx, spec.Model, append(path, name)); err != nil {
			return err
		}
		child := b.ready[spec.Model]
		for field, kind := range spec.Fields {
			if child.Definition.Output.Fields[field] != kind {
				return fmt.Errorf("model %s, input %s: %s must provide field %s as %s", name, table, spec.Model, field, kind)
			}
		}
		description = append(description, child.Revision)
	}
	if known {
		return nil
	}
	if len(b.steps) >= 16 {
		return errors.New("a calculation can use at most 16 distinct models")
	}
	data, err := json.Marshal(description)
	if err != nil {
		return err
	}
	step.Revision = fmt.Sprintf("%x", sha256.Sum256(data))
	b.ready[name] = step
	b.steps = append(b.steps, step)
	return nil
}

// Verify checks that no definition was edited while the calculation ran.
func (s Step) Verify(w Workspace) error {
	latest, check, err := w.Model(s.Name)
	if err != nil || !reflect.DeepEqual(s.Definition, latest) || s.Program.Code != check.Code {
		return fmt.Errorf("model %s changed during the calculation; run again", s.Name)
	}
	return nil
}
