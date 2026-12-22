package cli

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/ask-dipper/dipper/connectors"
	"github.com/ask-dipper/dipper/internal/query"
	"github.com/ask-dipper/dipper/internal/workspace"
)

const queryUsage = "Usage: dipper query <saved-name> or dipper query <connection> --file <path> [--from YYYY-MM-DD --to YYYY-MM-DD]"

func (e Env) query(ctx context.Context, args []string) int {
	if len(args) == 0 || len(args)%2 == 0 {
		return e.misused(queryUsage)
	}
	options := map[string]string{}
	for i := 1; i < len(args); i += 2 {
		key, value := args[i], args[i+1]
		if (key != "--file" && key != "--from" && key != "--to") || value == "" || options[key] != "" {
			return e.misused(queryUsage)
		}
		options[key] = value
	}
	request := query.Request{From: options["--from"], To: options["--to"]}
	if err := request.Validate(); err != nil {
		return e.misused(err.Error())
	}
	return e.result(e.runQuery(ctx, args[0], options["--file"], request))
}

type queryAnswer struct {
	Connection string    `json:"connection"`
	Account    string    `json:"account"`
	Simulation bool      `json:"simulation"`
	Revision   string    `json:"revision"`
	ObservedAt time.Time `json:"observedAt"`
	From       string    `json:"from,omitempty"`
	To         string    `json:"toExclusive,omitempty"`
	query.Result
}

func (e Env) runQuery(ctx context.Context, name, file string, request query.Request) error {
	w := workspace.Workspace{Dir: e.Dir}
	connection := name
	var text []byte
	var err error
	if file == "" {
		var saved workspace.Query
		saved, text, err = w.Query(name)
		connection = saved.Connection
	} else {
		if !filepath.IsAbs(file) {
			file = filepath.Join(e.Dir, file)
		}
		text, err = os.ReadFile(file)
	}
	if err != nil {
		return err
	}
	request.Text = string(text)
	setup, err := querySetup(w, connection)
	if err != nil {
		return err
	}
	if !setup.Simulated() {
		live, ok := setup.(connectors.Live)
		if !ok {
			return errors.New("this connector does not support live access")
		}
		if err := live.ValidateLiveQuery(ctx, request); err != nil {
			return err
		}
	}
	source, err := e.authorizeQuery(ctx, connection, setup)
	if err != nil {
		return err
	}
	result, err := source.Read(ctx, request)
	if err != nil {
		return err
	}
	// A revision describes the definition, not the date parameters or result.
	revision := sha256.Sum256([]byte(connection + "\x00" + setup.Address() + "\x00" + source.ID + "\x00" + request.Text))
	output := queryAnswer{
		Connection: connection, Account: source.Name, Simulation: setup.Simulated(),
		Revision: fmt.Sprintf("%x", revision), ObservedAt: time.Now().UTC(),
		From: request.From, To: request.To, Result: result,
	}
	encoder := json.NewEncoder(e.Stdout)
	encoder.SetIndent("", "  ")
	return encoder.Encode(output)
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
