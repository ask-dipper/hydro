package cli

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/ask-dipper/dipper/connectors"
	"github.com/ask-dipper/dipper/internal/query"
	"github.com/ask-dipper/dipper/internal/workspace"
)

const queryUsage = "Usage: dipper query <saved-name> or dipper query <connection> --file <path> [--from YYYY-MM-DD --to YYYY-MM-DD]"

func (e Env) query(ctx context.Context, args []string) int {
	name, file, request, err := parseRead(args, queryUsage, true)
	if err != nil {
		return e.misused(err.Error())
	}
	answer, err := e.readQuery(ctx, name, file, request, 0)
	if err != nil {
		return e.result(err)
	}
	encoder := json.NewEncoder(e.Stdout)
	encoder.SetIndent("", "  ")
	return e.result(encoder.Encode(answer))
}

func parseRead(args []string, usage string, allowFile bool) (string, string, query.Request, error) {
	if len(args) == 0 || len(args)%2 == 0 {
		return "", "", query.Request{}, errors.New(usage)
	}
	options := map[string]string{}
	for i := 1; i < len(args); i += 2 {
		key, value := args[i], args[i+1]
		if ((!allowFile || key != "--file") && key != "--from" && key != "--to") || value == "" || options[key] != "" {
			return "", "", query.Request{}, errors.New(usage)
		}
		options[key] = value
	}
	request := query.Request{From: options["--from"], To: options["--to"]}
	if err := request.Validate(); err != nil {
		return "", "", query.Request{}, err
	}

	return args[0], options["--file"], request, nil
}

type queryPlan struct {
	w                workspace.Workspace
	name             string
	saved            workspace.Query
	connection, text string
	setup            connectors.Setup
}

type openedQuery struct {
	queryPlan
	source   query.Source
	identity query.Observation
}

func loadQuery(w workspace.Workspace, name, file string) (queryPlan, error) {
	connection := name
	var text []byte
	var err error
	var empty queryPlan
	var saved workspace.Query
	if file == "" {
		saved, text, err = w.Query(name)
		connection = saved.Connection
	} else {
		if !filepath.IsAbs(file) {
			file = filepath.Join(w.Dir, file)
		}
		text, err = os.ReadFile(file)
	}
	if err != nil {
		return empty, err
	}
	setup, err := querySetup(w, connection)
	if err != nil {
		return empty, err
	}
	return queryPlan{w: w, name: name, saved: saved, connection: connection, text: string(text), setup: setup}, nil
}

func (e Env) readQuery(ctx context.Context, name, file string, request query.Request, days int) (query.Answer, error) {
	plan, err := loadQuery(workspace.Workspace{Dir: e.Dir}, name, file)
	if err != nil {
		return query.Answer{}, err
	}
	opened, err := e.openQuery(ctx, plan, request, days)
	if err != nil {
		return query.Answer{}, err
	}
	return opened.read(ctx, request, days)
}

func (e Env) openQuery(ctx context.Context, plan queryPlan, request query.Request, days int) (openedQuery, error) {
	var empty openedQuery
	setup, connection := plan.setup, plan.connection
	request.Text = plan.text
	if !setup.Simulated() {
		live, ok := setup.(connectors.Live)
		if !ok {
			return empty, errors.New("this connector does not support live access")
		}
		// Validate rolling queries with local dummy variables only. The actual
		// dates come from the verified source, never this computer's time zone.
		check := request
		if days != 0 {
			check = request.LastDays(time.Now().UTC(), days)
		}
		if err := live.ValidateLiveQuery(ctx, check); err != nil {
			return empty, err
		}
	}
	source, err := e.authorizeQuery(ctx, connection, setup)
	if err != nil {
		return empty, err
	}
	// A revision describes the question and account, not the dates or answer.
	definition, err := json.Marshal([]any{connection, setup.Kind(), setup.Address(), setup.Simulated(), setup.Resources(), source.ID, plan.text})
	if err != nil {
		return empty, err
	}
	identity := query.Observation{Connection: connection, Account: source.Name, Simulation: setup.Simulated(), Revision: fmt.Sprintf("%x", sha256.Sum256(definition))}
	return openedQuery{queryPlan: plan, source: source, identity: identity}, nil
}

func (q openedQuery) read(ctx context.Context, request query.Request, days int) (query.Answer, error) {
	var empty query.Answer
	request.Text = q.text
	source := q.source
	if days != 0 {
		today, err := source.Today()
		if err != nil {
			return empty, err
		}
		request = request.LastDays(today, days)
	}
	result, err := source.Read(ctx, request)
	if err != nil {
		return empty, err
	}
	if days != 0 {
		today, err := source.Today()
		if err != nil {
			return empty, err
		}
		if today.Format(time.DateOnly) != request.To {
			return empty, errors.New("the source rolled into a new day during the read; run again")
		}
	}
	if err := q.verify(); err != nil {
		return empty, err
	}
	observation := q.identity
	observation.ObservedAt = time.Now().UTC()
	observation.From, observation.To, observation.TimeZone = request.From, request.To, result.TimeZone
	return query.Answer{Observation: observation, Data: result.Data}, nil
}

func (q queryPlan) verify() error {
	if q.saved.Connection != "" {
		w, name, connection, saved, setup := q.w, q.name, q.connection, q.saved, q.setup
		// A prompt or a multi-page read may have taken minutes. Don't silently
		// publish an answer for a definition that changed in the meantime.
		current, b, err := w.Query(name)
		if err != nil || saved != current || string(b) != q.text {
			return errors.New("saved query changed during the read; run again")
		}
		latest, err := querySetup(w, connection)
		if err != nil || latest.Kind() != setup.Kind() || latest.Address() != setup.Address() || latest.Simulated() != setup.Simulated() || !slices.Equal(latest.Resources(), setup.Resources()) {
			return errors.New("connection changed during the read; run again")
		}
	}

	return nil
}

func querySetup(w workspace.Workspace, name string) (connectors.Setup, error) {
	kind, err := w.ConnectionType(name)
	if err != nil {
		return nil, err
	}
	if kind == "json-file" {
		return nil, errors.New("local file connections do not support direct queries")
	}
	setup, err := connectors.New(kind)
	if err != nil {
		return nil, err
	}
	if err := w.ReadConnection(name, setup); err != nil {
		return nil, err
	}
	return setup, setup.Validate()
}

func (e Env) authorizeQuery(ctx context.Context, name string, setup connectors.Setup) (query.Source, error) {
	id, err := credentialID(e.Dir, name)
	if err != nil {
		return query.Source{}, err
	}
	kind := setup.Kind()
	if !setup.Simulated() {
		b, err := liveBinding(id)
		if err != nil {
			return query.Source{}, err
		}
		if !b.matches(kind, setup) {
			return query.Source{}, fmt.Errorf("no verified access for this account; run dipper connect %s --live --name %s", kind, name)
		}
		return e.openLive(ctx, setup, b)
	}
	saved, err := savedCredential(id)
	if err != nil {
		return query.Source{}, err
	}
	if saved.Type != kind || saved.Address != setup.Address() {
		return query.Source{}, fmt.Errorf("no verified access for this account; run dipper connect %s --name %s", kind, name)
	}
	account, err := setup.CheckAccess(saved.Token)
	if err != nil {
		return query.Source{}, err
	}
	if account != saved.Account {
		return query.Source{}, errors.New("the verified account has changed")
	}
	reader, ok := setup.(query.Reader)
	if !ok {
		return query.Source{}, errors.New("this connection does not support direct queries")
	}
	return query.Source{Name: account, Reader: reader}, nil
}
