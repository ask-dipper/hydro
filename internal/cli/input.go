package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/ask-dipper/dipper/internal/query"
	"github.com/ask-dipper/dipper/internal/state"
	"github.com/ask-dipper/dipper/internal/workspace"
)

func (e Env) routineInput(ctx context.Context, w workspace.Workspace, r workspace.Routine) ([]byte, query.Evidence, error) {
	if r.Query == "" {
		source, err := w.Connection(r.Reads)
		if err != nil {
			return nil, query.Evidence{}, err
		}
		data, err := os.ReadFile(source.Path)
		return data, query.Evidence{}, err
	}
	_, _ = fmt.Fprintf(e.Stderr, "Query %s will feed a local script. Proposal details and explanations are recorded. Use only trusted scripts.\n", clean(r.Query))
	answer, err := e.readQuery(ctx, r.Query, "", query.Request{}, int(r.LastDays))
	if err != nil {
		return nil, query.Evidence{}, err
	}
	data, err := json.Marshal(answer)
	return data, answer.Evidence(r.Query), err
}

// Re-read the source without running a script again during approval. Only
// observation time may change. No result rows go into the proposal record.
func (e Env) recheckInput(ctx context.Context, r workspace.Routine, p state.Proposal) error {
	stale := fmt.Errorf("the input changed. Run dipper %s again for a fresh suggestion", p.Routine)
	if r.Query != p.Input.Name {
		return stale
	}
	if r.Query == "" {
		return nil
	}
	answer, err := e.readQuery(ctx, r.Query, "", query.Request{}, int(r.LastDays))
	if err != nil {
		return fmt.Errorf("could not recheck %s: %w", r.Query, err)
	}
	if answer.Evidence(r.Query).Facts() != p.Input.Facts() {
		return stale
	}
	return nil
}

func (e Env) showInput(input query.Evidence, target string) {
	if input.Name == "" {
		return
	}
	mode := "live"
	if input.Simulation {
		mode = "simulation"
	}
	e.printf("  Source: %s (%s, %s), read %s\n", input.Account, input.Connection, mode, input.ObservedAt.UTC().Format("2006-01-02 15:04:05 UTC"))
	e.printf("  Query: %s, revision %.12s\n", input.Name, input.Revision)
	if input.From != "" {
		last, _ := time.Parse(time.DateOnly, input.To)
		e.printf("  Period: %s through %s (%s)\n", input.From, last.AddDate(0, 0, -1).Format(time.DateOnly), input.TimeZone)
	}
	file, _, _ := strings.Cut(strings.TrimPrefix(target, "json-file:"), "#")
	e.printf("  Destination: %s (simulation)\n", file)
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
	if r.Query != "" {
		current, err := w.Routine(p.Routine)
		if err != nil {
			return r, err
		}
		if r.Query != current.Query || r.LastDays != current.LastDays {
			return r, errors.New("routine input changed during verification; try again")
		}
		r = current
	}
	return r, nil
}
