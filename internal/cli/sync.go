package cli

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/ask-dipper/dipper/internal/dataset"
	"github.com/ask-dipper/dipper/internal/query"
	"github.com/ask-dipper/dipper/internal/state"
	"github.com/ask-dipper/dipper/internal/workspace"
)

type localSource struct {
	identity query.Observation
	reader   query.Reader
	read     func(ctx context.Context, request query.Request, days int) (query.Answer, error)
}

func (q queryPlan) canSync() error {
	if q.view != "" {
		return errors.New("published views are read in place; use dipper query instead")
	}
	if !q.setup.Simulated() {
		return errors.New("local copies of live services are disabled; use dipper query instead")
	}
	return nil
}

// Recheck access even to stored data. Live services are deliberately excluded:
// a local copy cannot enforce revocation by the service.
func (e Env) localSource(ctx context.Context, reads, saved string) (localSource, error) {
	w := workspace.Workspace{Dir: e.Dir}
	if saved != "" {
		plan, err := loadQuery(w, saved, "", "")
		if err != nil {
			return localSource{}, err
		}
		if err := plan.canSync(); err != nil {
			return localSource{}, err
		}
		opened, err := e.openQuery(ctx, plan, query.Request{}, 0)
		if err != nil {
			return localSource{}, err
		}
		return localSource{identity: opened.identity, reader: opened.source.Reader, read: opened.read}, nil
	}
	c, err := w.Connection(reads)
	if err != nil {
		return localSource{}, err
	}
	path := strings.TrimPrefix(c.Target, "json-file:")
	f, err := os.Open(c.Path)
	if err != nil {
		return localSource{}, fmt.Errorf("cannot read %s", reads)
	}
	if err := f.Close(); err != nil {
		return localSource{}, err
	}
	identity := query.Observation{Connection: reads, Account: path, Simulation: true, Revision: fmt.Sprintf("%x", sha256.Sum256([]byte(c.Target))), TimeZone: "UTC"}
	return localSource{identity: identity, read: func(_ context.Context, _ query.Request, _ int) (query.Answer, error) {
		f, err := os.Open(c.Path)
		if err != nil {
			return query.Answer{}, err
		}
		defer func() { _ = f.Close() }()
		const maxBytes = 64 << 20
		b, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
		if err != nil || len(b) > maxBytes {
			return query.Answer{}, errors.New("expected a complete file of at most 64 MiB")
		}
		when := identity
		when.ObservedAt = time.Now().UTC()
		return query.Answer{Observation: when, Data: b}, nil
	}}, nil
}

func syncInfo(name string, def workspace.Sync, observation query.Observation) dataset.Info {
	return dataset.Info{
		Observation: observation, Sync: name, Query: def.Query, Collection: def.Collection,
		Key: def.Key, DateField: def.DateField, Fields: def.Fields, RequireRows: def.RequireRows,
	}
}

func (e Env) sync(ctx context.Context, args []string) int {
	name, _, request, err := parseRead(args, "Use dipper sync <name> [--from YYYY-MM-DD --to YYYY-MM-DD]", false)
	if err != nil {
		return e.misused(err.Error())
	}
	w := workspace.Workspace{Dir: e.Dir}
	def, err := w.Sync(name)
	if err != nil {
		return e.result(err)
	}
	if request.From != "" && def.DateField == "" {
		return e.misused("this sync does not keep dated history; choose a sync with date_field")
	}
	return e.result(e.refresh(ctx, w, name, def, request))
}

func (e Env) refresh(ctx context.Context, w workspace.Workspace, name string, def workspace.Sync, request query.Request) (err error) {
	store, err := state.Open(ctx, e.Dir)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, store.Close()) }()
	run, err := store.BeginSync(ctx, name)
	if err != nil {
		return err
	}
	stage := "source access"
	defer func() { err = errors.Join(err, run.Close(stage)) }()
	_, _ = fmt.Fprintf(e.Stderr, "Local copy in .dipper/data. Keep the last %d complete versions of %s.\n", def.Keep, clean(name))
	if len(def.Fields) > 0 {
		_, _ = fmt.Fprintf(e.Stderr, "Keeping only: %s.\n", strings.Join(slices.Sorted(maps.Keys(def.Fields)), ", "))
	} else {
		_, _ = fmt.Fprintf(e.Stderr, "Keeping every field in %s.\n", clean(def.Collection))
	}
	source, err := e.localSource(ctx, def.Reads, def.Query)
	if err != nil {
		return err
	}
	stage = "reading the source"
	answer, err := source.selection(ctx, def, request)
	if err != nil {
		return err
	}
	stage = "validating the data"
	snapshot, err := dataset.Select(syncInfo(name, def, answer.Observation), answer.Data)
	if err != nil {
		return err
	}
	if def.DateField != "" {
		stage = "checking existing coverage"
		snapshot, err = extendHistory(ctx, store, snapshot)
		if err != nil {
			return err
		}
	}
	stage = "rechecking settings"
	current, err := w.Sync(name)
	if err != nil || !reflect.DeepEqual(current, def) {
		return errors.New("the sync definition changed during the read; run again")
	}
	again, err := e.localSource(ctx, def.Reads, def.Query)
	if err != nil || again.identity != source.identity {
		return errors.New("the source changed during the read; run again")
	}
	stage = "publishing the version"
	version, err := run.Publish(ctx, snapshot, int(def.Keep))
	if err != nil {
		return err
	}
	unit := "records"
	if snapshot.Rows == 1 {
		unit = "record"
	}
	e.printf("Saved %s version %d: %d %s from %s (%s), read %s.\n", name, version, snapshot.Rows, unit, snapshot.Account, snapshot.Connection, displayTime(snapshot.ObservedAt.Format(time.RFC3339)))
	if snapshot.DateField != "" {
		e.printf("Refreshed %s to %s. Coverage: %s to %s (%s, ends excluded).\n", answer.From, answer.To, snapshot.From, snapshot.To, snapshot.TimeZone)
	}
	e.printf("Read it with dipper data %s --version %d.\n", name, version)
	return nil
}

func checkDateField(reader any, def workspace.Sync) error {
	source, ok := reader.(query.Dated)
	if !ok || source.PeriodField(def.Collection) != def.DateField {
		return errors.New("the source does not report dated history for that collection and date field")
	}
	return nil
}

func (s localSource) selection(ctx context.Context, def workspace.Sync, request query.Request) (query.Answer, error) {
	days := int(def.LastDays)
	if def.DateField != "" {
		if err := checkDateField(s.reader, def); err != nil {
			return query.Answer{}, err
		}
		if request.From != "" {
			today, err := s.reader.Today()
			if err != nil {
				return query.Answer{}, err
			}
			if request.To > today.Format(time.DateOnly) {
				return query.Answer{}, fmt.Errorf("only complete days are available; use --to %s or earlier", today.Format(time.DateOnly))
			}
			days = 0
		}
	}
	return s.read(ctx, request, days)
}

// Use the last success, never a failed attempt. The per-sync writer lock
// covers this read, the merge and publication of the new complete version.
func extendHistory(ctx context.Context, store *state.Store, current dataset.Snapshot) (dataset.Snapshot, error) {
	prior, err := store.LatestSync(ctx, current.Sync, true)
	if errors.Is(err, state.ErrNotFound) {
		return current, nil
	}
	if err != nil {
		return dataset.Snapshot{}, err
	}
	if !prior.Info.SameSource(current.Info) {
		return dataset.Snapshot{}, state.ErrDifferentSource
	}
	previous, err := store.Snapshot(ctx, current.Info, prior.Version)
	if err != nil {
		return dataset.Snapshot{}, err
	}
	return current.Extend(previous)
}

func (e Env) data(ctx context.Context, args []string) int {
	if len(args) >= 2 && args[1] == "--compare" {
		return e.compare(ctx, args)
	}
	const usage = "Use dipper data <name> [--version <number>] or dipper data <name> --compare <older> <newer> [--values]"
	var version int64
	if len(args) == 3 && args[1] == "--version" {
		var ok bool
		version, ok = number(args[2:])
		if !ok {
			return e.misused(usage)
		}
	} else if len(args) != 1 {
		return e.misused(usage)
	}
	snapshot, err := e.readVersion(ctx, args[0], version)
	if err != nil {
		return e.result(err)
	}
	encoder := json.NewEncoder(e.Stdout)
	encoder.SetIndent("", "  ")
	return e.result(encoder.Encode(snapshot))
}

func (e Env) readVersion(ctx context.Context, name string, version int64) (dataset.Snapshot, error) {
	one, err := e.readVersions(ctx, name, version)
	if err != nil {
		return dataset.Snapshot{}, err
	}
	return one[0], nil
}

// Authorize all requested versions under the same definition. A caller
// comparing versions reads the newer one first. Retention only removes a
// prefix, so finding the older one last also confirms both are still kept.
func (e Env) readVersions(ctx context.Context, name string, versions ...int64) ([]dataset.Snapshot, error) {
	w := workspace.Workspace{Dir: e.Dir}
	var result []dataset.Snapshot
	def, err := w.Sync(name)
	if err != nil {
		return result, err
	}
	source, err := e.localSource(ctx, def.Reads, def.Query)
	if err != nil {
		return result, err
	}
	err = e.withState(ctx, func(store *state.Store) error {
		if store == nil {
			return fmt.Errorf("no stored data; run dipper sync %s", name)
		}
		for _, version := range versions {
			snapshot, err := store.Snapshot(ctx, syncInfo(name, def, source.identity), version)
			if err != nil {
				return err
			}
			if def.RequireRows {
				if err := snapshot.CheckNonempty(); err != nil {
					return err
				}
			}
			result = append(result, snapshot)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}
