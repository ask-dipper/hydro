package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/zalando/go-keyring"

	"github.com/ask-dipper/dipper/connectors"
	"github.com/ask-dipper/dipper/internal/query"
)

// Only the verified identity persists. An unsandboxed routine running as the
// same user could otherwise retrieve a live token from the login keychain.
const liveService = "Dipper verified live accounts"

type binding struct {
	Type, Address, ID, Account string
	Reads                      []string
}

func liveBinding(key string) (binding, error) {
	var b binding
	raw, err := keyring.Get(liveService, key)
	if errors.Is(err, keyring.ErrNotFound) {
		return b, nil
	}
	if err != nil || json.Unmarshal([]byte(raw), &b) != nil || b.ID == "" || b.Account == "" {
		return binding{}, errStorage
	}
	return b, nil
}

func (b binding) matches(kind string, setup connectors.Setup) bool {
	return b.ID != "" && b.Type == kind && b.Address == setup.Address() && slices.Equal(b.Reads, setup.Resources())
}

func (e Env) openLive(ctx context.Context, setup connectors.Setup, b binding) (query.Source, error) {
	live, ok := setup.(connectors.Live)
	if !ok || setup.Simulated() {
		return query.Source{}, errors.New("live access is not supported for this connection")
	}
	if e.Stdin == nil || !isTerminal(e.Stdin) || !isTerminal(e.Stderr) {
		return query.Source{}, errors.New("live access requires an interactive terminal")
	}
	_, _ = fmt.Fprintf(e.Stderr, "Live read-only access: %s (%s). Token used once, never saved.\n", clean(setup.Address()), clean(strings.Join(setup.Resources(), ", ")))
	token, err := e.readToken("Access token: ")
	if err != nil {
		return query.Source{}, err
	}
	source, err := live.OpenLive(ctx, token)
	if err != nil {
		return query.Source{}, err
	}
	if source.ID == "" || source.Name == "" || (b.ID != "" && source.ID != b.ID) {
		return query.Source{}, errors.New("unverified or changed account; refusing access")
	}
	return source, nil
}

func (e Env) connectLive(ctx context.Context, kind, name, path string, setup connectors.Setup, fresh bool) error {
	key, err := credentialID(e.Dir, name)
	if err != nil {
		return err
	}
	b, err := liveBinding(key)
	if err != nil {
		return err
	}
	if b.ID != "" && (b.Type != kind || b.Address != setup.Address()) {
		return errors.New("this name is already bound to another live account; choose another --name")
	}
	source, err := e.openLive(ctx, setup, b)
	if err != nil {
		return err
	}
	data, err := json.Marshal(binding{kind, setup.Address(), source.ID, source.Name, setup.Resources()})
	if err != nil {
		return err
	}
	if fresh {
		if err := createDefinition(e.Dir, path, setup); err != nil {
			return err
		}
	}
	if keyring.Set(liveService, key, string(data)) != nil {
		if fresh {
			return errors.Join(errStorage, os.Remove(filepath.Join(e.Dir, path)))
		}
		return errStorage
	}
	e.printf("Verified (live): %s\nRead: %s\nWrite: none\n", source.Name, strings.Join(setup.Resources(), ", "))
	if fresh {
		e.printf("Saved %s\n", path)
	}
	return nil
}
