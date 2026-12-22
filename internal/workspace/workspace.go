// Package workspace reads the files that define a business's routines.
package workspace

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/goccy/go-yaml"

	"github.com/ask-dipper/dipper/internal/limits"
)

// Routine is a file in routines/. Its file name is its command.
type Routine struct {
	Description string `yaml:"description"`
	Reads       string `yaml:"reads"`
	Proposes    string `yaml:"proposes"`
	Notes       string `yaml:"notes"`
	Run         string `yaml:"run"`

	// Limits can tighten the connection's limits, never loosen them.
	Limits limits.Limits `yaml:"limits"`
}

// Connection is a file in connections/.
type Connection struct {
	Type string `yaml:"type"`
	File string `yaml:"file"`

	// Actions are the only changes the connection allows, with their limits.
	Actions map[string]limits.Limits `yaml:"actions"`
}

// Workspace is a folder holding routines, connections and notes.
type Workspace struct{ Dir string }

var validName = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)

// RoutineNames lists the routines in the workspace, in order.
func (w Workspace) RoutineNames() ([]string, error) {
	entries, err := os.ReadDir(filepath.Join(w.Dir, "routines"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var names []string
	for _, e := range entries {
		if name, ok := strings.CutSuffix(e.Name(), ".yaml"); ok {
			names = append(names, name)
		}
	}
	return names, nil
}

// Routine reads one routine. The error is fs.ErrNotExist if there isn't one.
func (w Workspace) Routine(name string) (Routine, error) {
	var r Routine
	if !validName.MatchString(name) {
		return r, fmt.Errorf("routine %q: %w (names use lowercase letters, numbers and dashes)", name, fs.ErrNotExist)
	}
	path := filepath.Join("routines", name+".yaml")
	if err := w.read(path, &r); err != nil {
		return r, err
	}
	err := required(path, "description", r.Description, "reads", r.Reads, "proposes", r.Proposes, "run", r.Run)
	if err != nil {
		return r, err
	}
	if want := r.Reads + ".set-budget"; r.Proposes != want {
		return r, fmt.Errorf("%s: proposes is %q, but the only action available is %q", path, r.Proposes, want)
	}
	return r, nil
}

// Connection reads one connection.
func (w Workspace) Connection(name string) (Connection, error) {
	var c Connection
	path := filepath.Join("connections", name+".yaml")
	if !validName.MatchString(name) {
		return c, fmt.Errorf("connection %q: names use lowercase letters, numbers and dashes", name)
	}
	if err := w.read(path, &c); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return c, fmt.Errorf("there is no connection called %q: expected a file at %s", name, path)
		}
		return c, err
	}
	if err := required(path, "type", c.Type, "file", c.File); err != nil {
		return c, err
	}
	if c.Type != "fake-ads" {
		return c, fmt.Errorf("%s: type is %q, but the only type available is \"fake-ads\"", path, c.Type)
	}
	for action := range c.Actions {
		if action != "set-budget" {
			return c, fmt.Errorf("%s: %q isn't an action, and the only one available is \"set-budget\"", path, action)
		}
	}
	if !filepath.IsLocal(c.File) {
		return c, fmt.Errorf("%s: file must be inside the workspace", path)
	}
	return c, nil
}

// Notes reads a notes file and returns the text under each heading.
func (w Workspace) Notes(name string) (map[string]string, error) {
	if name == "" {
		return nil, nil
	}
	if !filepath.IsLocal(name) {
		return nil, fmt.Errorf("notes %q must be inside the notes folder", name)
	}
	b, err := os.ReadFile(filepath.Join(w.Dir, "notes", name))
	if err != nil {
		return nil, err
	}
	notes, heading := map[string]string{}, ""
	for line := range strings.Lines(string(b)) {
		if h, ok := strings.CutPrefix(line, "## "); ok {
			heading = strings.TrimSpace(h)
			continue
		}
		if strings.HasPrefix(line, "# ") {
			heading = ""
			continue
		}
		notes[heading] = strings.TrimSpace(notes[heading] + " " + strings.TrimSpace(line))
	}
	return notes, nil
}

func (w Workspace) read(path string, into any) error {
	b, err := os.ReadFile(filepath.Join(w.Dir, path))
	if err != nil {
		return err
	}
	// Strict, so a setting Dipper doesn't enforce is never silently ignored.
	dec := yaml.NewDecoder(bytes.NewReader(b), yaml.Strict())
	if err := dec.Decode(into); err != nil && !errors.Is(err, io.EOF) {
		return fmt.Errorf("%s has a mistake:\n%s", path, yaml.FormatError(err, false, true))
	}
	var values any
	if err := yaml.Unmarshal(b, &values); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	if name := blank(values, "the file"); values != nil && name != "" {
		return fmt.Errorf("%s: %s is blank, so give it a value or remove it", path, name)
	}
	var extra any
	if err := dec.Decode(&extra); !errors.Is(err, io.EOF) {
		return fmt.Errorf("%s: only one set of settings is allowed, so remove the extra --- line", path)
	}
	return nil
}

// blank finds a setting with no value. A blank limit would otherwise mean no
// limit at all.
func blank(value any, name string) string {
	switch v := value.(type) {
	case nil:
		return name
	case map[string]any:
		for key, inner := range v {
			if found := blank(inner, strconv.Quote(key)); found != "" {
				return found
			}
		}
	case []any:
		for _, inner := range v {
			if found := blank(inner, "an item in "+name); found != "" {
				return found
			}
		}
	}
	return ""
}

// required takes pairs of setting names and values.
func required(path string, pairs ...string) error {
	for i := 1; i < len(pairs); i += 2 {
		if pairs[i] == "" {
			return fmt.Errorf("%s: %q is missing", path, pairs[i-1])
		}
	}
	return nil
}
