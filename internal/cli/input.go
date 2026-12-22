package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"time"

	"github.com/ask-dipper/dipper/internal/dataset"
	"github.com/ask-dipper/dipper/internal/query"
	"github.com/ask-dipper/dipper/internal/state"
	"github.com/ask-dipper/dipper/internal/workspace"
)

func (e Env) routineInput(ctx context.Context, r workspace.Routine) ([]byte, query.Evidence, error) {
	if r.Reads != "" {
		return e.readInput(ctx, r.Input)
	}
	label := "Query " + r.Query
	if r.Sync != "" {
		label = "Sync " + r.Sync
	} else if r.Model != "" {
		label = "Model " + r.Model
	}
	_, _ = fmt.Fprintf(e.Stderr, "%s will feed a local script. Proposal details and explanations are recorded. Use only trusted scripts.\n", clean(label))
	return e.readInput(ctx, r.Input)
}

func (e Env) readInput(ctx context.Context, input workspace.Input) ([]byte, query.Evidence, error) {
	var empty query.Evidence
	if input.Reads != "" {
		source, err := e.localSource(ctx, input.Reads, "")
		if err != nil {
			return nil, empty, err
		}
		answer, err := source.read(ctx, query.Request{}, 0)
		if err != nil {
			return nil, empty, err
		}
		if !answer.Data.IsValid() {
			return nil, empty, fmt.Errorf("%s: expected valid JSON without repeated field names", input.Reads)
		}
		proof := answer.Evidence(input.Reads)
		proof.File = true
		return answer.Data, proof, nil
	}
	if input.Model != "" {
		report, err := e.calculate(ctx, input.Model, routineModel)
		if err != nil {
			return nil, empty, err
		}
		proof, err := report.evidence()
		if err != nil {
			return nil, empty, err
		}
		data, err := json.Marshal(report)
		return data, proof, err
	}
	if input.Sync != "" {
		snapshot, stored, err := e.versionFor(ctx, input)
		if err != nil {
			return nil, empty, err
		}
		data, err := json.Marshal(snapshot)
		if err != nil {
			return nil, empty, err
		}
		evidence := (query.Answer{Observation: snapshot.Observation, Data: data}).Evidence(input.Sync)
		evidence.Stored = stored
		return data, evidence, nil
	}
	answer, err := e.readQuery(ctx, input.Query, "", query.Request{}, int(input.LastDays))
	if err != nil {
		return nil, empty, err
	}
	data, err := json.Marshal(answer)
	return data, answer.Evidence(input.Query), err
}

func (e Env) verifyFile(ctx context.Context, input workspace.Input, original query.Evidence) error {
	_, current, err := e.readInput(ctx, input)
	if err != nil {
		return fmt.Errorf("could not recheck %s: %w", input.Reads, err)
	}
	if !reflect.DeepEqual(original.Facts(), current.Facts()) {
		return errors.New("the input file changed during the read; run the routine again")
	}
	return nil
}

func (e Env) versionFor(ctx context.Context, input workspace.Input) (dataset.Snapshot, query.Retained, error) {
	selected := int64(input.Version)
	latest := input.Version == workspace.Latest
	if latest {
		selected = 0
	}
	snapshot, err := e.readVersion(ctx, input.Sync, selected)
	if err != nil {
		return dataset.Snapshot{}, query.Retained{}, err
	}
	stored := query.Retained{Number: snapshot.Version, Latest: latest, OldestAt: snapshot.OldestRead(), MaxAge: time.Duration(input.MaxAge)}
	return snapshot, stored, stored.Fresh(input.Sync, snapshot.ObservedAt, time.Now())
}

// Re-read the input without running a script during approval. For a stored
// answer this rechecks access, retention, selection and any maximum age.
func (e Env) recheckInput(ctx context.Context, r workspace.Routine, p state.Proposal) error {
	stale := fmt.Errorf("the input changed. Run dipper %s again for a fresh suggestion", p.Routine)
	if r.Reads != "" {
		if !p.Input.File || p.Input.Name != r.Reads {
			return stale
		}
		// A fresh file fingerprint is checked inside Store.Start after the
		// destination-specific checks, which give more useful errors.
		return nil
	}
	if p.Input.File || r.Query+r.Sync+r.Model != p.Input.Name || (r.Sync != "") != (p.Input.Stored.Number != 0) || (r.Model != "") != (len(p.Input.Inputs) != 0) {
		return stale
	}
	_, current, err := e.readInput(ctx, r.Input)
	if err != nil {
		return fmt.Errorf("could not recheck %s: %w", p.Input.Name, err)
	}
	if !reflect.DeepEqual(current.Facts(), p.Input.Facts()) {
		return stale
	}
	return nil
}

func (e Env) showInput(input query.Evidence, target string) {
	if input.Name == "" || input.File {
		return
	}
	e.showEvidence(input)
	file := strings.TrimPrefix(target, "json-file:")
	if strings.Count(file, "#") == 1 {
		file, _, _ = strings.Cut(file, "#")
	} else {
		// Historical entries with more than one separator cannot be split
		// reliably. Show the whole target instead of guessing a file.
		file = target
	}
	e.printf("  Destination: %s (simulation)\n", file)
}

func (e Env) showEvidence(input query.Evidence) {
	if len(input.Inputs) > 0 {
		e.printf("  Model: %s, revision %.12s, calculated %s\n", input.Name, input.Revision, displayTime(input.ObservedAt.Format(time.RFC3339)))
		for _, part := range input.Inputs {
			kind := part.Collection
			if len(part.Source.Inputs) > 0 {
				kind = "model"
			}
			e.printf("  Input: %s (%s)\n", part.Table, kind)
			e.showEvidence(part.Source)
		}
		return
	}
	mode := "live"
	if input.Simulation {
		mode = "simulation"
	} else if input.View != "" {
		mode = "published file"
	}
	e.printf("  Source: %s (%s, %s), read %s\n", input.Account, input.Connection, mode, input.ObservedAt.UTC().Format("2006-01-02 15:04:05 UTC"))
	if input.View != "" {
		e.printf("  View: %s, source version: %s\n", input.View, input.SourceVersion)
	}
	if stored := input.Stored; stored.Number > 0 {
		selection := "pinned"
		if stored.Latest {
			selection = "latest"
		}
		e.printf("  Sync: %s, version %d (%s)\n", input.Name, stored.Number, selection)
		if !stored.OldestAt.Equal(input.ObservedAt) {
			e.printf("  Oldest part read: %s\n", displayTime(stored.OldestAt.Format(time.RFC3339)))
		}
		if stored.MaxAge > 0 {
			e.printf("  Maximum age: %s\n", stored.AgeLimit())
		}
	} else if input.Name != "" {
		e.printf("  Query: %s, revision %.12s\n", input.Name, input.Revision)
	}
	if input.From != "" {
		last, _ := time.Parse(time.DateOnly, input.To)
		e.printf("  Period: %s through %s (%s)\n", input.From, last.AddDate(0, 0, -1).Format(time.DateOnly), input.TimeZone)
	}
}

// Read permissions, limits and the destination again after a slow or
// interactive source check. An edit must not redirect a pending approval.
func (e Env) verifiedRoutine(ctx context.Context, w workspace.Workspace, p state.Proposal) (workspace.Routine, error) {
	r, err := w.Routine(p.Routine)
	if err != nil {
		return r, err
	}
	if err := e.recheckInput(ctx, r, p); err != nil {
		return r, err
	}
	if r.Reads == "" {
		current, err := w.Routine(p.Routine)
		if err != nil {
			return r, err
		}
		if r.Input != current.Input {
			return r, errors.New("routine input changed during verification; try again")
		}
		r = current
	}
	return r, nil
}
