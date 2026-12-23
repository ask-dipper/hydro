package cli

import (
	"bytes"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
)

const (
	configFile    = "dipper.json"
	configVersion = 1
)

// initWorkspace creates the configuration file. It never replaces an existing
// one, because the owner may have edited it.
func initWorkspace(stdout io.Writer) error {
	file, err := os.OpenFile(configFile, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if errors.Is(err, fs.ErrExist) {
		// A directory or broken link is not a config the owner could have edited.
		if info, statErr := os.Stat(configFile); statErr != nil || !info.Mode().IsRegular() {
			return fmt.Errorf("%s exists but is not a usable file; move it, then run 'dipper init' again", configFile)
		}
		_, err = fmt.Fprintf(stdout, "%s already exists; left unchanged\n", configFile)
		return err
	}
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(file, "{\n  \"version\": %d\n}\n", configVersion)
	if err = errors.Join(err, file.Close()); err != nil {
		// A partial file would make the next init report success.
		return errors.Join(err, os.Remove(configFile))
	}
	_, err = fmt.Fprintf(stdout, "Created %s\n", configFile)
	return err
}

type config struct {
	socket string // Empty until the owner names a store connection.
}

func validateWorkspace(stdout io.Writer) error {
	_, err := loadConfig()
	problems := []error{err}
	valid := []string{configFile}
	jobs, err := filepath.Glob(filepath.Join(jobsDir, "*.json"))
	problems = append(problems, err)
	for _, path := range jobs {
		_, err := loadJob(path)
		problems = append(problems, err)
		valid = append(valid, path)
	}
	triggers, err := filepath.Glob(filepath.Join(triggersDir, "*.json"))
	problems = append(problems, err)
	for _, path := range triggers {
		_, err := loadTrigger(path)
		problems = append(problems, err)
		valid = append(valid, path)
	}
	if err := errors.Join(problems...); err != nil {
		return err
	}
	for _, path := range valid {
		if _, err := fmt.Fprintf(stdout, "%s is valid\n", path); err != nil {
			return err
		}
	}
	return nil
}

func loadConfig() (config, error) {
	raw, err := os.ReadFile(configFile)
	if errors.Is(err, fs.ErrNotExist) {
		return config{}, fmt.Errorf("no %s in the current directory; run this from your workspace folder, or run 'dipper init' to create a new workspace here", configFile)
	}
	if err != nil {
		return config{}, err
	}
	top, err := parseFields(configFile, raw)
	if err != nil {
		return config{}, err
	}
	var c config
	if version, ok := top.take("version"); ok && string(version) != fmt.Sprint(configVersion) {
		top.problem("field \"version\" must be the number %d, the only version this dipper supports", configVersion)
	}
	if _, ok := top.values["store"]; ok {
		store := top.object("store")
		c.socket = store.text("socket")
		store.finish()
	}
	top.finish()
	return c, errors.Join(*top.problems...)
}

// fields reads one JSON object and collects every problem by field name. It
// never repeats a field's text, in case someone pasted a credential there.
type fields struct {
	file, prefix string
	values       map[string]jsontext.Value
	problems     *[]error
}

func parseFields(file string, raw []byte) (fields, error) {
	f := fields{file: file, problems: new([]error)}
	if err := json.Unmarshal(raw, &f.values); err != nil {
		if syntax, ok := errors.AsType[*jsontext.SyntacticError](err); ok {
			line := 1 + bytes.Count(raw[:min(int(syntax.ByteOffset), len(raw))], []byte("\n"))
			if errors.Is(err, jsontext.ErrDuplicateName) {
				return f, fmt.Errorf("%s:%d: field %q appears more than once", file, line, syntax.JSONPointer.LastToken())
			}
			return f, fmt.Errorf("%s:%d: not valid JSON", file, line)
		}
		return f, fmt.Errorf("%s: must contain a JSON object", file)
	}
	if f.values == nil { // JSON null
		return f, fmt.Errorf("%s: must contain a JSON object", file)
	}
	return f, nil
}

func (f fields) problem(format string, args ...any) {
	*f.problems = append(*f.problems, fmt.Errorf("%s: %s", f.file, fmt.Sprintf(format, args...)))
}

// take removes a required field, so finish can report whatever is left.
func (f fields) take(name string) (jsontext.Value, bool) {
	value, ok := f.values[name]
	if !ok {
		f.problem("missing field %q", f.prefix+name)
	}
	delete(f.values, name)
	return value, ok
}

func (f fields) object(name string) fields {
	inner := fields{file: f.file, prefix: f.prefix + name + ".", problems: f.problems}
	value, ok := f.take(name)
	if ok && (value.Kind() != '{' || json.Unmarshal(value, &inner.values) != nil) {
		f.problem("field %q must be a JSON object", f.prefix+name)
		ok = false
	}
	if !ok {
		// Its own fields can't be checked, so don't report them as missing.
		inner.problems = new([]error)
	}
	return inner
}

func (f fields) text(name string) string {
	var s string
	if value, ok := f.take(name); ok && (json.Unmarshal(value, &s) != nil || s == "") {
		f.problem("field %q must be text", f.prefix+name)
	}
	return s
}

func (f fields) count(name string) int {
	var n int
	value, ok := f.take(name)
	if ok && (value.Kind() != '0' || json.Unmarshal(value, &n) != nil || n < 0) {
		f.problem("field %q must be a whole number, 0 or more", f.prefix+name)
	}
	return n
}

func (f fields) flag(name string) bool {
	value, ok := f.take(name)
	if ok && value.Kind() != 't' && value.Kind() != 'f' {
		f.problem("field %q must be true or false", f.prefix+name)
	}
	return value.Kind() == 't'
}

func (f fields) finish() {
	for _, name := range slices.Sorted(maps.Keys(f.values)) {
		f.problem("unknown field %q", f.prefix+name)
	}
}

func (f fields) texts(name string) []string {
	value, ok := f.take(name)
	if !ok {
		return nil
	}
	var texts []string
	if value.Kind() != '[' || json.Unmarshal(value, &texts) != nil || slices.Contains(texts, "") {
		f.problem("field %q must be a list of texts", f.prefix+name)
	}
	return texts
}
