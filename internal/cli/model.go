package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"time"

	"github.com/ask-dipper/dipper/internal/dataset"
	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/model"
	"github.com/ask-dipper/dipper/internal/query"
	"github.com/ask-dipper/dipper/internal/workspace"
)

type modelReport struct {
	modelDetails
	Data []item.Item `json:"data"`
}

type modelDetails struct {
	Model       string        `json:"model"`
	Description string        `json:"description"`
	Engine      string        `json:"engine,omitempty"`
	Revision    string        `json:"revision"`
	ComputedAt  time.Time     `json:"computedAt"`
	Inputs      []modelSource `json:"inputs"`
}

type modelSource struct {
	*query.Observation
	Calculation *modelDetails  `json:"calculation,omitempty"`
	Table       string         `json:"table"`
	Collection  string         `json:"collection,omitempty"`
	Query       string         `json:"query,omitempty"`
	Sync        string         `json:"sync,omitempty"`
	Version     int64          `json:"version,omitempty"`
	Latest      bool           `json:"latest,omitempty"`
	MaxAge      string         `json:"maxAge,omitempty"`
	Coverage    []dataset.Span `json:"coverage,omitempty"`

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
	proof.Inputs = r.dependencies()
	return proof, nil
}

func (d modelDetails) dependencies() []query.Dependency {
	inputs := make([]query.Dependency, 0, len(d.Inputs))
	for _, input := range d.Inputs {
		source := query.Evidence{Digest: input.digest}
		if child := input.Calculation; child != nil {
			source.Name = child.Model
			source.Revision = child.Revision
			source.ObservedAt = child.ComputedAt
			source.Inputs = child.dependencies()
		} else {
			source.Name = input.Query
			if input.Sync != "" {
				source.Name = input.Sync
			}
			source.Observation = *input.Observation
			source.Stored = input.stored
		}
		inputs = append(inputs, query.Dependency{Table: input.Table, Collection: input.Collection, Source: source})
	}
	return inputs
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
		steps, err := w.Calculation(ctx, name)
		if err != nil {
			return err
		}
		suffix := ""
		if scripts := pythonModels(steps); scripts != "" {
			suffix = "  [Python: " + scripts + "; needs --allow-python]"
		}
		e.printf("%s  %s%s\n", name, steps[len(steps)-1].Definition.Description, suffix)
	}
	return nil
}

func (e Env) model(ctx context.Context, args []string) int {
	use := reportModel
	if len(args) == 2 && args[1] == "--allow-python" {
		use = trustedReport
	} else if len(args) != 1 {
		return e.misused("Use dipper model <name> [--allow-python]")
	}
	report, err := e.calculate(ctx, args[0], use)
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
		source := modelSource{Observation: &snapshot.Observation, Collection: snapshot.Collection, Query: snapshot.Query, Sync: snapshot.Sync, Version: stored.Number, Latest: stored.Latest, Coverage: snapshot.Coverage, stored: stored}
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
		plan, err := loadQuery(workspace.Workspace{Dir: e.Dir}, input.Query, "", "")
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
		return reading{source: modelSource{Observation: &answer.Observation, Query: input.Query}, data: answer.Data, recheck: func() (json.RawMessage, error) {
			if plan.view == "" {
				return nil, plan.verify()
			}
			// A published file might be replaced while a later source is read.
			current, err := opened.read(ctx, query.Request{}, 0)
			if err != nil {
				return nil, err
			}
			if current.Revision != answer.Revision {
				return nil, errors.New("the view definition changed during the calculation")
			}
			return current.Data, nil
		}}, nil
	default:
		source, err := e.localSource(ctx, input.Reads, "")
		if err != nil {
			return empty, err
		}
		answer, err := source.read(ctx, query.Request{}, 0)
		if err != nil {
			return empty, err
		}
		return reading{source: modelSource{Observation: &answer.Observation}, data: answer.Data, recheck: func() (json.RawMessage, error) {
			latest, err := e.localSource(ctx, input.Reads, "")
			if err != nil || latest.identity != source.identity {
				return nil, errors.New("the input file connection changed during the calculation")
			}
			current, err := latest.read(ctx, query.Request{}, 0)
			return current.Data, err
		}}, nil
	}
}
