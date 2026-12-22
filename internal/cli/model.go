package cli

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"time"

	"github.com/ask-dipper/dipper/internal/dataset"
	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/model"
	"github.com/ask-dipper/dipper/internal/query"
	"github.com/ask-dipper/dipper/internal/workspace"
)

type modelReport struct {
	Model       string        `json:"model"`
	Description string        `json:"description"`
	Revision    string        `json:"revision"`
	ComputedAt  time.Time     `json:"computedAt"`
	Inputs      []modelSource `json:"inputs"`
	Data        []item.Item   `json:"data"`
}

type modelSource struct {
	query.Observation
	Table      string         `json:"table"`
	Collection string         `json:"collection"`
	Query      string         `json:"query,omitempty"`
	Sync       string         `json:"sync,omitempty"`
	Version    int64          `json:"version,omitempty"`
	Latest     bool           `json:"latest,omitempty"`
	MaxAge     string         `json:"maxAge,omitempty"`
	Coverage   []dataset.Span `json:"coverage,omitempty"`

	// Used for proposal evidence only. Not part of the command result.
	digest string
	stored query.Retained
}

func (r modelReport) evidence() (query.Evidence, error) {
	result, err := json.Marshal(r.Data)
	if err != nil {
		return query.Evidence{}, err
	}
	answer := query.Answer{Revision: r.Revision, ObservedAt: r.ComputedAt, Data: result}
	proof := answer.Evidence(r.Model)
	for _, input := range r.Inputs {
		name := input.Query
		if input.Sync != "" {
			name = input.Sync
		}
		source := query.Evidence{Observation: input.Observation, Name: name, Digest: input.digest, Stored: input.stored}
		proof.Inputs = append(proof.Inputs, query.Dependency{Table: input.Table, Collection: input.Collection, Source: source})
	}
	return proof, nil
}

func (e Env) models(ctx context.Context) error {
	w := workspace.Workspace{Dir: e.Dir}
	names, err := w.ModelNames()
	if err != nil {
		return err
	}
	if len(names) == 0 {
		e.printf("No models in this folder.\n")
		return nil
	}
	for _, name := range names {
		def, program, err := w.Model(name)
		if err != nil {
			return err
		}
		if err := program.Check(ctx); err != nil {
			return fmt.Errorf("model %s: %w", name, err)
		}
		e.printf("%s  %s\n", name, def.Description)
	}
	return nil
}

func (e Env) model(ctx context.Context, args []string) int {
	if len(args) != 1 {
		return e.misused("Use dipper model <name>")
	}
	report, err := e.calculate(ctx, args[0])
	if err != nil {
		return e.result(err)
	}
	encoder := json.NewEncoder(e.Stdout)
	encoder.SetIndent("", "  ")
	return e.result(encoder.Encode(report))
}

type reading struct {
	source  modelSource
	data    json.RawMessage
	recheck func() (json.RawMessage, error)
}

func (e Env) calculate(ctx context.Context, name string) (modelReport, error) {
	var empty modelReport
	w := workspace.Workspace{Dir: e.Dir}
	def, program, err := w.Model(name)
	if err != nil {
		return empty, err
	}
	if err := program.Check(ctx); err != nil {
		return empty, fmt.Errorf("model %s: %w", name, err)
	}
	definition, err := json.Marshal([]any{def, program.SQL})
	if err != nil {
		return empty, err
	}
	report := modelReport{Model: name, Description: def.Description, Revision: fmt.Sprintf("%x", sha256.Sum256(definition))}
	// A saved query may provide several tables. Read it only once for this
	// calculation so those tables use the same answer and prompt only once.
	cache := map[workspace.Input]reading{}
	for _, name := range slices.Sorted(maps.Keys(def.Inputs)) {
		input := def.Inputs[name]
		result, ok := cache[input.Input]
		if !ok {
			result, err = e.modelReading(ctx, input.Input)
			if err != nil {
				return empty, fmt.Errorf("input %s: %w", name, err)
			}
			cache[input.Input] = result
		}
		source := result.source
		source.Table = name
		if input.Collection != "" {
			source.Collection = input.Collection
		}
		table := program.Inputs[name]
		table.Rows, err = dataset.Rows(result.data, source.Collection)
		if err != nil {
			return empty, fmt.Errorf("input %s: %w", name, err)
		}
		program.Inputs[name] = table
		report.Inputs = append(report.Inputs, source)
	}
	report.Data, err = program.Run(ctx)
	if err != nil {
		return empty, fmt.Errorf("model %s: %w", name, err)
	}
	for i, source := range report.Inputs {
		digest, err := program.Inputs[source.Table].Fingerprint()
		if err != nil {
			return empty, err
		}
		report.Inputs[i].digest = digest
	}
	for input, result := range cache {
		fresh, err := result.recheck()
		if err != nil {
			return empty, fmt.Errorf("input from %s: %w", result.source.Connection, err)
		}
		if fresh != nil && !bytes.Equal(result.data, fresh) {
			if err := report.checkFields(def, input, fresh); err != nil {
				return empty, err
			}
		}
	}
	latest, check, err := w.Model(name)
	if err != nil || !reflect.DeepEqual(def, latest) || program.SQL != check.SQL {
		return empty, errors.New("the model changed during the calculation; run again")
	}
	report.ComputedAt = time.Now().UTC()
	return report, nil
}

// An earlier file may change while other sources are being read. Check
// every table using that file again without invalidating unrelated edits.
func (r modelReport) checkFields(def workspace.Model, input workspace.Input, data json.RawMessage) error {
	for _, source := range r.Inputs {
		spec := def.Inputs[source.Table]
		if spec.Input != input {
			continue
		}
		rows, err := dataset.Rows(data, source.Collection)
		if err != nil {
			return fmt.Errorf("input %s: %w", source.Table, err)
		}
		digest, err := (model.Table{Schema: spec.Schema, Rows: rows}).Fingerprint()
		if err != nil || digest != source.digest {
			return fmt.Errorf("input %s changed during the calculation; run again", source.Table)
		}
	}
	return nil
}

func (e Env) modelReading(ctx context.Context, input workspace.Input) (reading, error) {
	var empty reading
	switch {
	case input.Sync != "":
		snapshot, stored, err := e.versionFor(ctx, input)
		if err != nil {
			return empty, err
		}
		source := modelSource{Observation: snapshot.Observation, Collection: snapshot.Collection, Query: snapshot.Query, Sync: snapshot.Sync, Version: stored.Number, Latest: stored.Latest, Coverage: snapshot.Coverage, stored: stored}
		if stored.MaxAge != 0 {
			source.MaxAge = stored.AgeLimit()
		}
		return reading{source: source, data: snapshot.Data, recheck: func() (json.RawMessage, error) {
			current, _, err := e.versionFor(ctx, input)
			if err != nil {
				return nil, err
			}
			if !reflect.DeepEqual(current.Info, snapshot.Info) || !bytes.Equal(current.Data, snapshot.Data) {
				return nil, errors.New("the stored input changed while calculating; run again")
			}
			return nil, nil
		}}, nil
	case input.Query != "":
		plan, err := loadQuery(workspace.Workspace{Dir: e.Dir}, input.Query, "")
		if err != nil {
			return empty, err
		}
		opened, err := e.openQuery(ctx, plan, query.Request{}, int(input.LastDays))
		if err != nil {
			return empty, err
		}
		answer, err := opened.read(ctx, query.Request{}, int(input.LastDays))
		if err != nil {
			return empty, err
		}
		return reading{source: modelSource{Observation: answer.Observation, Query: input.Query}, data: answer.Data, recheck: func() (json.RawMessage, error) { return nil, plan.verify() }}, nil
	default:
		source, err := e.localSource(ctx, input.Reads, "")
		if err != nil {
			return empty, err
		}
		answer, err := source.read(ctx, query.Request{}, 0)
		if err != nil {
			return empty, err
		}
		return reading{source: modelSource{Observation: answer.Observation}, data: answer.Data, recheck: func() (json.RawMessage, error) {
			latest, err := e.localSource(ctx, input.Reads, "")
			if err != nil || latest.identity != source.identity {
				return nil, errors.New("the input file connection changed during the calculation")
			}
			current, err := latest.read(ctx, query.Request{}, 0)
			return current.Data, err
		}}, nil
	}
}
