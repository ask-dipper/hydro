// Package workspace reads the files that define a business's routines.
package workspace

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/goccy/go-yaml"

	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/limits"
)

// Query names a connection and either a document or a published view.
type Query struct {
	Connection string `yaml:"connection"`
	File       string `yaml:"file"`
	View       string `yaml:"view"`
}

// Query reads a saved definition and its document without following links out
// of the queries folder.
func (w Workspace) Query(name string) (Query, []byte, error) {
	var q Query
	if !validName.MatchString(name) {
		return q, nil, errors.New("query names use lowercase letters, numbers and dashes")
	}
	path := filepath.Join("queries", name+".yaml")
	if err := w.read(path, &q); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return q, nil, fmt.Errorf("no saved query at %s; use --file to query a connection directly", path)
		}
		return q, nil, fmt.Errorf("%s: expected connection and file or view", path)
	}
	if err := required(path, "connection", q.Connection); err != nil {
		return q, nil, err
	}
	if (q.File == "") == (q.View == "") {
		return q, nil, fmt.Errorf("%s: choose either file or view", path)
	}
	if q.View != "" {
		return q, nil, nil
	}
	if !filepath.IsLocal(q.File) {
		return q, nil, fmt.Errorf("%s: file must be inside queries", path)
	}
	root, err := os.OpenRoot(filepath.Join(w.Dir, "queries"))
	if err != nil {
		return q, nil, err
	}
	defer func() { _ = root.Close() }()
	data, err := root.ReadFile(q.File)
	if failure, ok := errors.AsType[*fs.PathError](err); ok {
		err = &fs.PathError{Op: failure.Op, Path: filepath.Join("queries", q.File), Err: failure.Err}
	}
	return q, data, err
}

// Routine is a file in routines/. Its file name is its command.
type Routine struct {
	Description string `yaml:"description"`
	Input       `yaml:",inline"`
	Proposes    string `yaml:"proposes"`
	Notes       string `yaml:"notes"`
	Run         string `yaml:"run"`

	// Limits can tighten the connection's limits, never loosen them.
	Limits limits.Limits `yaml:"limits"`
}

// Days counts complete calendar days, with zero reserved for an omitted setting.
type Days int

// UnmarshalYAML rejects fractions, non-decimal spellings and zero.
func (d *Days) UnmarshalYAML(data []byte) error {
	text := strings.TrimSpace(string(data))
	n, err := strconv.Atoi(text)
	if err != nil || n < 1 || n > 36500 || strconv.Itoa(n) != text {
		return errors.New("last_complete_days must be a whole number from 1 to 36500")
	}
	*d = Days(n)
	return nil
}

// Connection is a file in connections/.
type Connection struct {
	Type string `yaml:"type"`
	File string `yaml:"file"`

	// Path is where the file really is, following links. Target identifies it
	// whatever the connection is called.
	Path   string `yaml:"-"`
	Target string `yaml:"-"`

	// Actions are the only changes the connection allows, with their limits.
	Actions map[string]Action `yaml:"actions"`
}

// Action is a change a connection allows. It updates something that exists or
// adds something new.
type Action struct {
	Update string `yaml:"update"`
	Add    string `yaml:"add"`

	// NamedBy is the field that tells items apart, or "name" if left out.
	NamedBy string `yaml:"named_by"`

	// Sets are the only fields the action may set.
	Sets []string `yaml:"sets"`
	// Optional are the fields in Sets that something new can do without.
	Optional []string `yaml:"optional"`
	// Show are other fields the person deciding needs to see.
	Show []string `yaml:"show"`
	// ShownAs says how to write a field, with # for its value.
	ShownAs map[string]string `yaml:"shown_as"`

	Limits limits.Limits `yaml:"limits"`

	// Approval is always required for now, so this only makes it visible.
	Approval string `yaml:"approval"`
}

// Collection is the list the action works on.
func (a Action) Collection() string { return a.Update + a.Add }

// Key is the field that tells items apart.
func (a Action) Key() string {
	if a.NamedBy != "" {
		return a.NamedBy
	}
	return "name"
}

func (a Action) validate() error {
	if err := a.Limits.ValidateTotals(); err != nil {
		return err
	}
	if (a.Update == "") == (a.Add == "") {
		return errors.New(`needs either "update" or "add", and not both`)
	}
	// The last # in a target separates the file from the list. Filenames
	// can include #, so lists must not.
	if strings.Contains(a.Collection(), "#") {
		return errors.New("the list name cannot contain #; choose a different list")
	}
	if len(a.Sets) == 0 {
		return errors.New(`"sets" is missing`)
	}
	if item.Identity(a.Key()) == "" || item.Identity(a.Collection()) == "" {
		return errors.New("the list and identifying field must have visible names")
	}
	if err := fieldList("sets", a.Sets); err != nil {
		return err
	}
	if err := fieldList("show", a.Show); err != nil {
		return err
	}
	if err := fieldList("optional", a.Optional); err != nil {
		return err
	}
	if slices.Contains(a.Sets, a.Key()) {
		return fmt.Errorf("sets can't include %s, because that's how Dipper tells things apart", a.Key())
	}
	if a.Approval != "" && a.Approval != "required" {
		return fmt.Errorf("approval is %q, but it can only be \"required\" for now", a.Approval)
	}
	for field, format := range a.ShownAs {
		if strings.Count(format, "#") != 1 {
			return fmt.Errorf("shown_as for %s needs one # where the value goes", field)
		}
	}
	for _, field := range a.Optional {
		if !slices.Contains(a.Sets, field) {
			return fmt.Errorf("%s is optional, but isn't in sets", field)
		}
	}
	if a.Add == "" {
		if len(a.Optional) > 0 {
			return errors.New("optional only makes sense with \"add\"")
		}
		return nil
	}
	return a.ValidateLimits(a.Limits)
}

// ValidateLimits applies the same rules to limits on the routine and the
// connection. Only an addition's full set of possible fields is known.
func (a Action) ValidateLimits(rules limits.Limits) error {
	if a.Add == "" {
		return nil
	}
	for _, field := range slices.Concat(a.Show, slices.Sorted(maps.Keys(rules))) {
		if field != a.Key() && !slices.Contains(a.Sets, field) {
			return fmt.Errorf("%s isn't in sets, so something new won't have it", field)
		}
		if rules[field].MaxChange != nil {
			return fmt.Errorf("%s has a max_change, but something new has nothing to change from", field)
		}
	}
	return nil
}

// Sets determines the order of fields in a new record. A repeated field
// there would write the same JSON name twice.
func fieldList(setting string, fields []string) error {
	seen := map[string]bool{}
	for _, field := range fields {
		if item.Identity(field) == "" {
			return fmt.Errorf("%s needs visible field names", setting)
		}
		if seen[field] {
			return fmt.Errorf("%s lists %q more than once", setting, field)
		}
		seen[field] = true
	}
	return nil
}

// Workspace is a folder holding routines, connections and notes.
type Workspace struct{ Dir string }

var validName = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)

// RoutineNames lists the routines in the workspace, in order.
func (w Workspace) RoutineNames() ([]string, error) {
	return w.names("routines")
}

// QueryNames lists saved queries in filename order.
func (w Workspace) QueryNames() ([]string, error) { return w.names("queries") }

// ConnectionNames lists connection definitions in filename order.
func (w Workspace) ConnectionNames() ([]string, error) { return w.names("connections") }

func (w Workspace) names(folder string) ([]string, error) {
	entries, err := os.ReadDir(filepath.Join(w.Dir, folder))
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
	if err := r.Limits.ValidateTotals(); err != nil {
		return r, fmt.Errorf("%s: %w", path, err)
	}
	if err := r.validate(); err != nil {
		return r, fmt.Errorf("%s: %w", path, err)
	}
	err := required(path, "description", r.Description, "proposes", r.Proposes, "run", r.Run)
	if err != nil {
		return r, err
	}
	if _, action, ok := strings.Cut(r.Proposes, "."); !ok || action == "" {
		return r, fmt.Errorf("%s: proposes is %q, but it should be a connection and an action, such as %s.do-something", path, r.Proposes, "example")
	}
	return r, nil
}

// ConnectionPath validates a name before using it in a path.
func ConnectionPath(name string) (string, error) {
	if !validName.MatchString(name) {
		return "", fmt.Errorf("connection %q: names use lowercase letters, numbers and dashes", name)
	}
	return filepath.Join("connections", name+".yaml"), nil
}

// ConnectionType chooses the reader for an existing connection.
func (w Workspace) ConnectionType(name string) (string, error) {
	path, err := ConnectionPath(name)
	if err != nil {
		return "", err
	}
	data, err := os.ReadFile(filepath.Join(w.Dir, path))
	if err != nil {
		return "", err
	}
	var header struct {
		Type string `yaml:"type"`
	}
	if yaml.Unmarshal(data, &header) != nil || header.Type == "" {
		return "", fmt.Errorf("%s: expected a connection with a type", path)
	}
	return header.Type, nil
}

// ReadConnection reads a connector's own settings using the same strict rules.
func (w Workspace) ReadConnection(name string, settings any) error {
	path, err := ConnectionPath(name)
	if err != nil {
		return err
	}
	if err := w.read(path, settings); err != nil {
		return fmt.Errorf("%s: invalid settings; keep credentials out of connection files", path)
	}
	return nil
}

// Connection reads a file connection for the local routine runner.
func (w Workspace) Connection(name string) (Connection, error) {
	var c Connection
	path, err := ConnectionPath(name)
	if err != nil {
		return c, err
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
	if c.Type != "json-file" {
		return c, fmt.Errorf("%s: type is %q, but the only type available is \"json-file\"", path, c.Type)
	}
	for name, action := range c.Actions {
		if !validName.MatchString(name) {
			return c, fmt.Errorf("%s: action %q: names use lowercase letters, numbers and dashes", path, name)
		}
		if err := action.validate(); err != nil {
			return c, fmt.Errorf("%s: %s: %w", path, name, err)
		}
	}
	if !filepath.IsLocal(c.File) {
		return c, fmt.Errorf("%s: file must be inside the workspace", path)
	}
	root, err := filepath.EvalSymlinks(w.Dir)
	if err != nil {
		return c, err
	}
	if c.Path, err = filepath.EvalSymlinks(filepath.Join(w.Dir, c.File)); err != nil {
		return c, fmt.Errorf("%s: %w", path, err)
	}
	inside, err := filepath.Rel(root, c.Path)
	if err != nil || !filepath.IsLocal(inside) {
		return c, fmt.Errorf("%s: file must be inside the workspace, but it links to %s", path, c.Path)
	}
	// Some systems ignore capitals, so two spellings could be one file.
	if err := spelledAsOnDisk(root, inside); err != nil {
		return c, fmt.Errorf("%s: %w", path, err)
	}
	if folder, _, _ := strings.Cut(filepath.ToSlash(inside), "/"); folder == ".dipper" {
		return c, fmt.Errorf("%s: the private .dipper folder cannot be a data source or destination", path)
	}
	info, err := os.Stat(c.Path)
	if err != nil || !info.Mode().IsRegular() {
		return c, fmt.Errorf("%s: the source must be a regular local file", path)
	}
	c.Target = c.Type + ":" + filepath.ToSlash(inside)
	return c, nil
}

// SharedLimits enforces rolling limits on the same underlying collection
// even when a different action or connection reaches it.
func (w Workspace) SharedLimits(name string, c Connection, collection string) (limits.Limits, error) {
	names, err := w.ConnectionNames()
	if err != nil {
		return nil, err
	}
	var shared limits.Limits
	for _, alias := range names {
		current := c
		if alias != name {
			kind, err := w.ConnectionType(alias)
			if err != nil {
				return nil, err
			}
			if kind != "json-file" {
				continue
			}
			current, err = w.Connection(alias)
			if err != nil {
				return nil, err
			}
			if current.Target != c.Target {
				continue
			}
		}
		for _, actionName := range slices.Sorted(maps.Keys(current.Actions)) {
			a := current.Actions[actionName]
			if a.Collection() == collection {
				shared = limits.Stricter(shared, a.Limits.Shared())
			}
		}
	}
	return shared, nil
}

func spelledAsOnDisk(folder, path string) error {
	for part := range strings.SplitSeq(filepath.ToSlash(path), "/") {
		entries, err := os.ReadDir(folder)
		if err != nil {
			return err
		}
		if !slices.ContainsFunc(entries, func(e fs.DirEntry) bool { return e.Name() == part }) {
			return fmt.Errorf("file is %q, but it's spelled differently on disk", path)
		}
		folder = filepath.Join(folder, part)
	}
	return nil
}

// NotesPath checks a routine's optional notes file without reading it.
func (w Workspace) NotesPath(name string) (string, error) {
	if name == "" {
		return "", nil
	}
	if !filepath.IsLocal(name) {
		return "", fmt.Errorf("notes %q must be inside the notes folder", name)
	}
	path := filepath.Join(w.Dir, "notes", name)
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("%s: expected a notes file", path)
	}
	return path, nil
}

// Notes reads a notes file and returns the text under each heading.
func (w Workspace) Notes(name string) (map[string]string, error) {
	path, err := w.NotesPath(name)
	if err != nil || path == "" {
		return nil, err
	}
	b, err := os.ReadFile(path)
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
		if len(v) == 0 {
			return name
		}
		for key, inner := range v {
			if found := blank(inner, strconv.Quote(key)); found != "" {
				return found
			}
		}
	case []any:
		if len(v) == 0 {
			return name
		}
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
