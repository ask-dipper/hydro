package cli

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/goccy/go-yaml"
	"github.com/zalando/go-keyring"
	"golang.org/x/term"

	"github.com/ask-dipper/dipper/connectors"
	"github.com/ask-dipper/dipper/internal/workspace"
)

// Demo credentials must never be used by a live connector.
const demoService = "Dipper simulated connections"

var errStorage = errors.New("protected storage unavailable; unlock your login keychain or secret service and try again")

type demoCredential struct{ Type, Address, Account, Token string }

// Bind the keyring entry to this directory, not to a file that travels
// with a copied workspace. Keep paths and store names out of keyring labels.
func credentialID(dir, name string) (string, error) {
	path, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}
	path, err = filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	var info syscall.Stat_t
	if err := syscall.Stat(path, &info); err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%s\x00%d:%d:%s", path, info.Dev, info.Ino, name)))), nil
}

func savedCredential(id string) (demoCredential, error) {
	var saved demoCredential
	raw, err := keyring.Get(demoService, id)
	if errors.Is(err, keyring.ErrNotFound) {
		return saved, nil
	}
	if err != nil || json.Unmarshal([]byte(raw), &saved) != nil || saved.Token == "" || saved.Account == "" {
		return demoCredential{}, errStorage
	}
	return saved, nil
}

const connectUsage = "Usage: dipper connect <type> [--live] [--name <name>] [--reads <list>]"

func (e Env) connect(ctx context.Context, kind, name string, live bool, reads []string) error {
	settings, err := connectors.New(kind)
	if err != nil {
		return err
	}
	setup, ok := settings.(connectors.Setup)
	if !ok {
		return fmt.Errorf("define a %s connection in connections/ with its file and allowed views", kind)
	}
	path, err := workspace.ConnectionPath(name)
	if err != nil {
		return err
	}
	w := workspace.Workspace{Dir: e.Dir}
	full := filepath.Join(e.Dir, path)
	_, err = os.Lstat(full)
	fresh := errors.Is(err, fs.ErrNotExist)
	if err != nil && !fresh {
		return err
	}
	if !fresh {
		if len(reads) > 0 {
			return errors.New("--reads only applies to a new connection; choose a different --name")
		}
		current, err := w.ConnectionType(name)
		if err != nil {
			return err
		}
		if current != kind {
			return fmt.Errorf("%s already uses a different connector; choose another --name", path)
		}
		if err := w.ReadConnection(name, setup); err != nil {
			return err
		}
		if err := setup.Validate(); err != nil {
			return err
		}
	}
	if !fresh && setup.Simulated() == live {
		return errors.New("connection mode differs; use --live for a live connection, or choose a different --name")
	}
	if e.Stdin == nil || !isTerminal(e.Stdin) || !isTerminal(e.Stderr) {
		return errors.New("connect needs a terminal; never pass credentials as arguments")
	}
	tty := e.Stderr

	in := bufio.NewReader(e.Stdin)
	ask := func(prompt string) (string, error) {
		_, _ = fmt.Fprint(tty, prompt)
		line, err := in.ReadString('\n')
		if err != nil {
			return "", errors.New("setup cancelled")
		}
		return strings.TrimSpace(line), nil
	}
	if live {
		if fresh {
			liveSetup, ok := setup.(connectors.Live)
			if !ok {
				return errors.New("this connector does not support live access")
			}
			address, err := ask("Live account domain: ")
			if err != nil {
				return err
			}
			liveSetup.ConfigureLive(address, reads)
			if err := setup.Validate(); err != nil {
				return err
			}
		}
		return e.connectLive(ctx, kind, name, path, setup, fresh)
	}
	_, _ = fmt.Fprintln(tty, "Simulation only. Never enter real store credentials.")
	if fresh {
		address, err := ask(setup.Prompt())
		if err != nil {
			return err
		}
		setup.Configure(address)
		if err := setup.Validate(); err != nil {
			return err
		}
	}
	id, err := credentialID(e.Dir, name)
	if err != nil {
		return err
	}
	saved, err := savedCredential(id)
	if err != nil {
		return err
	}
	if saved.Token != "" && (saved.Type != kind || saved.Address != setup.Address()) {
		return errors.New("this name is already bound to another account; choose another --name")
	}
	token := saved.Token
	if token != "" {
		answer, err := ask("Verify saved access or replace the demo token? [v/r]: ")
		if err != nil {
			return err
		}
		switch answer {
		case "v":
		case "r":
			token = ""
		default:
			return errors.New("setup cancelled")
		}
	}
	if token == "" {
		token, err = e.readToken(fmt.Sprintf("Demo token (type %s): ", setup.DemoToken()))
		if err != nil {
			return err
		}
	}
	account, err := setup.CheckAccess(token)
	if err != nil {
		return err
	}
	if saved.Account != "" && saved.Account != account {
		return errors.New("account changed; choose another --name")
	}
	if fresh {
		if err := createDefinition(e.Dir, path, setup); err != nil {
			return err
		}
	}
	if token != saved.Token {
		data, err := json.Marshal(demoCredential{kind, setup.Address(), account, token})
		if err != nil || keyring.Set(demoService, id, string(data)) != nil {
			if fresh {
				return errors.Join(errStorage, os.Remove(full))
			}
			return errStorage
		}
	}
	e.printf("Verified (simulation): %s\nRead: %s\nWrite: none\n", account, strings.Join(setup.Resources(), ", "))
	if fresh {
		e.printf("Saved %s\n", path)
	}
	return nil
}

// Turn off echo before displaying the prompt, even for fast paste.
func (e Env) readToken(prompt string) (string, error) {
	fd := int(e.Stdin.Fd())
	state, err := term.MakeRaw(fd)
	if err != nil {
		return "", errors.New("could not hide terminal input")
	}
	defer func() { _ = term.Restore(fd, state) }()
	stream := struct {
		io.Reader
		io.Writer
	}{e.Stdin, e.Stderr}
	tty := term.NewTerminal(stream, "")
	token, err := tty.ReadPassword(prompt)
	if err != nil {
		return "", errors.New("setup cancelled")
	}
	return token, nil
}

// Never overwrite an existing definition, including a dangling link.
func createDefinition(dir, path string, setup connectors.Setup) error {
	data, err := yaml.Marshal(setup)
	if err != nil {
		return err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	if err := root.MkdirAll("connections", 0o700); err != nil {
		return err
	}
	f, err := root.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, writeErr := f.Write(data)
	if err := errors.Join(writeErr, f.Close()); err != nil {
		return errors.Join(err, root.Remove(path))
	}
	return nil
}

func (e Env) connections() error {
	w := workspace.Workspace{Dir: e.Dir}
	names, err := w.ConnectionNames()
	if err != nil {
		return err
	}
	if len(names) == 0 {
		e.printf("No connections in this folder. Use dipper connect <type> to add one.\n")
		return nil
	}
	e.printf("NAME  TYPE  ACCOUNT OR FILE  LAST VERIFIED ACCESS\n")
	var problems error
	for _, name := range names {
		if err := e.showConnection(w, name); err != nil {
			problems = errors.Join(problems, err)
		}
	}
	return problems
}

func (e Env) showConnection(w workspace.Workspace, name string) error {
	kind, err := w.ConnectionType(name)
	if err != nil {
		return err
	}
	if kind == "json-file" {
		c, err := w.Connection(name)
		if err != nil {
			return err
		}
		access := "Read-only"
		if len(c.Actions) > 0 {
			access = "Local actions"
		}
		e.printf("%s  %s  %s  %s\n", name, kind, c.File, access)
		return nil
	}
	settings, err := querySetup(w, name)
	if err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	if views, ok := settings.(connectors.Views); ok {
		e.printf("%s  %s  %s  Read-only views: %s (not opened)\n", name, kind, settings.Address(), strings.Join(views.ViewsList(), ", "))
		return nil
	}
	setup, ok := settings.(connectors.Setup)
	if !ok {
		return errors.New("this connection does not support interactive setup")
	}
	id, err := credentialID(e.Dir, name)
	if err != nil {
		return err
	}
	if !setup.Simulated() {
		b, err := liveBinding(id)
		account, access := setup.Address(), "Not verified"
		if err != nil {
			access = "Storage unavailable"
		} else if b.matches(kind, setup) {
			account, access = b.Account, "Read-only"
		}
		e.printf("%s  %s (live)  %s  %s\n", name, kind, account, access)
		return err
	}
	saved, err := savedCredential(id)
	account, access := setup.Address(), "Not verified"
	if err != nil {
		access = "Storage unavailable"
	} else if saved.Type == kind && saved.Address == setup.Address() {
		account, access = saved.Account, "Read-only"
	}
	e.printf("%s  %s (simulation)  %s  %s\n", name, kind, account, access)
	return err
}
