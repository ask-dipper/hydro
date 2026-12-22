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

const queryUsage = "Usage: dipper query <saved-name> or dipper query <connection> --file <path> [--from YYYY-MM-DD --to YYYY-MM-DD] or dipper query <connection> --view <view>"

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
		period := key == "--from" || key == "--to"
		direct := allowFile && (key == "--file" || key == "--view")
		if (!period && !direct) || value == "" || options[key] != "" {
			return "", "", query.Request{}, errors.New(usage)
		}
		options[key] = value
	}
	if options["--view"] != "" && len(options) != 1 {
		return "", "", query.Request{}, errors.New(usage)
	}
	request := query.Request{From: options["--from"], To: options["--to"], View: options["--view"]}
	if err := request.Validate(); err != nil {
		return "", "", query.Request{}, err
	}

	return args[0], options["--file"], request, nil
}

type queryPlan struct {
	w                      workspace.Workspace
	name                   string
	saved                  workspace.Query
	connection, text, view string
	setup                  connectors.Settings
}

type openedQuery struct {
	queryPlan
	source   query.Source
	identity query.Observation
}

func loadQuery(w workspace.Workspace, name, file, view string) (queryPlan, error) {
	connection := name
	var text []byte
	var err error
	var empty queryPlan
	var saved workspace.Query
	if file == "" && view == "" {
		saved, text, err = w.Query(name)
		connection, view = saved.Connection, saved.View
	} else if file != "" {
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
	_, published := setup.(connectors.Views)
	if published && view == "" {
		return empty, errors.New("choose a published view with --view or a saved query; SQL files are not allowed")
	}
	if !published && view != "" {
		return empty, errors.New("this connection does not support named views")
	}
	return queryPlan{w: w, name: name, saved: saved, connection: connection, text: string(text), setup: setup, view: view}, nil
}

func (e Env) readQuery(ctx context.Context, name, file string, request query.Request, days int) (query.Answer, error) {
	plan, err := loadQuery(workspace.Workspace{Dir: e.Dir}, name, file, request.View)
	if err != nil {
		return query.Answer{}, err
	}
	opened, err := e.openQuery(ctx, plan, request, days)
	if err != nil {
		return query.Answer{}, err
	}
	return opened.read(ctx, request, days)
}

// validate checks the question without opening the source. Use dates only
// as local dummy variables; the actual read uses the source's own calendar.
func (q queryPlan) validate(ctx context.Context, request query.Request, days int) error {
	if views, ok := q.setup.(connectors.Views); ok {
		if days != 0 || request.From != "" || request.To != "" {
			return errors.New("a published view does not accept dates")
		}
		if !slices.Contains(views.ViewsList(), q.view) {
			return errors.New("choose a view allowed by this connection")
		}
		return nil
	}
	setup, ok := q.setup.(connectors.Setup)
	if !ok {
		return errors.New("this connection does not support queries")
	}
	request.Text = q.text
	if days != 0 {
		request = request.LastDays(time.Now().UTC(), days)
	}
	return setup.ValidateQuery(ctx, request)
}

func (e Env) openQuery(ctx context.Context, plan queryPlan, request query.Request, days int) (openedQuery, error) {
	var empty openedQuery
	settings, connection := plan.setup, plan.connection
	if local, ok := settings.(connectors.Views); ok {
		if err := plan.validate(ctx, request, days); err != nil {
			return empty, err
		}
		source, err := local.OpenView(e.Dir, plan.view)
		if err != nil {
			return empty, err
		}
		return plan.opened(source)
	}
	setup, ok := settings.(connectors.Setup)
	if !ok {
		return empty, errors.New("this connection does not support queries")
	}
	if !setup.Simulated() {
		if _, ok := setup.(connectors.Live); !ok {
			return empty, errors.New("this connector does not support live access")
		}
		if err := plan.validate(ctx, request, days); err != nil {
			return empty, err
		}
	}
	source, err := e.authorizeQuery(ctx, connection, setup)
	if err != nil {
		return empty, err
	}
	return plan.opened(source)
}

func (q queryPlan) opened(source query.Source) (openedQuery, error) {
	setup, connection := q.setup, q.connection
	// A revision describes the question and account, not the dates or answer.
	definition, err := json.Marshal([]any{connection, setup.Kind(), setup.Address(), setup.Simulated(), setup.Resources(), source.ID, q.text})
	if err != nil {
		return openedQuery{}, err
	}
	identity := query.Observation{Connection: connection, Account: source.Name, Simulation: setup.Simulated(), Revision: fmt.Sprintf("%x", sha256.Sum256(definition))}
	return openedQuery{queryPlan: q, source: source, identity: identity}, nil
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
	if q.view != "" {
		observation.View = q.view
		observation.SourceVersion = "unknown"
		observation.Revision = fmt.Sprintf("%x", sha256.Sum256([]byte(observation.Revision+":"+result.Definition)))
	}
	observation.ObservedAt = time.Now().UTC()
	observation.From, observation.To, observation.TimeZone = request.From, request.To, result.TimeZone
	return query.Answer{Observation: observation, Data: result.Data}, nil
}

func (q queryPlan) verify() error {
	if q.saved.Connection != "" {
		w, name, saved := q.w, q.name, q.saved
		// A prompt or a multi-page read may have taken minutes. Don't silently
		// publish an answer for a definition that changed in the meantime.
		current, b, err := w.Query(name)
		if err != nil || saved != current || string(b) != q.text {
			return errors.New("saved query changed during the read; run again")
		}
	}
	if q.saved.Connection != "" || q.view != "" {
		latest, err := querySetup(q.w, q.connection)
		setup := q.setup
		if err != nil || latest.Kind() != setup.Kind() || latest.Address() != setup.Address() || latest.Simulated() != setup.Simulated() || !slices.Equal(latest.Resources(), setup.Resources()) {
			return errors.New("connection changed during the read; run again")
		}
	}
	return nil
}

func querySetup(w workspace.Workspace, name string) (connectors.Settings, error) {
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
