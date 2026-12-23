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

func validateWorkspace(stdout io.Writer) error {
	raw, err := os.ReadFile(configFile)
	if errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("no %s in the current directory; run this from your workspace folder, or run 'dipper init' to create a new workspace here", configFile)
	}
	if err != nil {
		return err
	}
	if err := checkConfig(raw); err != nil {
		return err
	}
	_, err = fmt.Fprintf(stdout, "%s is valid\n", configFile)
	return err
}

// checkConfig reports every invalid field by name. It never repeats a field's
// text, in case someone pasted a credential there.
func checkConfig(raw []byte) error {
	var fields map[string]jsontext.Value
	if err := json.Unmarshal(raw, &fields); err != nil {
		if syntax, ok := errors.AsType[*jsontext.SyntacticError](err); ok {
			line := 1 + bytes.Count(raw[:min(int(syntax.ByteOffset), len(raw))], []byte("\n"))
			if errors.Is(err, jsontext.ErrDuplicateName) {
				return fmt.Errorf("%s:%d: field %q appears more than once", configFile, line, syntax.JSONPointer.LastToken())
			}
			return fmt.Errorf("%s:%d: not valid JSON", configFile, line)
		}
		return fmt.Errorf("%s: must contain a JSON object", configFile)
	}
	if fields == nil { // JSON null
		return fmt.Errorf("%s: must contain a JSON object", configFile)
	}

	var problems []error
	if version, ok := fields["version"]; !ok {
		problems = append(problems, fmt.Errorf("%s: missing field \"version\"", configFile))
	} else if string(version) != fmt.Sprint(configVersion) {
		problems = append(problems, fmt.Errorf("%s: field \"version\" must be the number %d, the only version this dipper supports", configFile, configVersion))
	}
	for _, name := range slices.Sorted(maps.Keys(fields)) {
		if name != "version" {
			problems = append(problems, fmt.Errorf("%s: unknown field %q", configFile, name))
		}
	}
	return errors.Join(problems...)
}
