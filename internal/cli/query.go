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
	setup, account, err := e.querySource(w, connection)
	if err != nil {
		return err
	}
	reader, ok := setup.(query.Reader)
	if !ok {
		return errors.New("this connection does not support direct queries")
	}
	result, err := reader.Read(ctx, request)
	if err != nil {
		return err
	}
	// A revision describes the definition, not the date parameters or result.
	revision := sha256.Sum256([]byte(connection + "\x00" + setup.Address() + "\x00" + request.Text))
	output := queryAnswer{
		Connection: connection, Account: account, Simulation: true,
		Revision: fmt.Sprintf("%x", revision), ObservedAt: time.Now().UTC(),
		From: request.From, To: request.To, Result: result,
	}
	encoder := json.NewEncoder(e.Stdout)
	encoder.SetIndent("", "  ")
	return encoder.Encode(output)
}

func (e Env) querySource(w workspace.Workspace, name string) (connectors.Setup, string, error) {
	kind, err := w.ConnectionType(name)
	if err != nil {
		return nil, "", err
	}
	if kind == "json-file" {
		return nil, "", errors.New("local file connections do not support direct queries")
	}
	setup, err := connectors.New(kind)
	if err != nil {
		return nil, "", err
	}
	if err := w.ReadConnection(name, setup); err != nil {
		return nil, "", err
	}
	if err := setup.Validate(); err != nil {
		return nil, "", err
	}
	id, err := credentialID(e.Dir, name)
	if err != nil {
		return nil, "", err
	}
	saved, err := savedCredential(id)
	if err != nil {
		return nil, "", err
	}
	if saved.Type != kind || saved.Address != setup.Address() {
		return nil, "", fmt.Errorf("no verified access for this account; run dipper connect %s --name %s", kind, name)
	}
	account, err := setup.CheckAccess(saved.Token)
	if err != nil {
		return nil, "", err
	}
	if account != saved.Account {
		return nil, "", errors.New("the verified account has changed")
	}
	return setup, account, nil
}
