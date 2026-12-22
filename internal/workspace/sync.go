package workspace

import (
	"errors"
	"fmt"
	"io/fs"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/model"
)

// Versions is the number of complete local versions to keep.
type Versions int

// UnmarshalYAML rejects zero, fractions and non-decimal spellings.
func (v *Versions) UnmarshalYAML(data []byte) error {
	text := strings.TrimSpace(string(data))
	n, err := strconv.Atoi(text)
	if err != nil || n < 1 || n > 10000 || strconv.Itoa(n) != text {
		return errors.New("keep_versions must be a whole number from 1 to 10000")
	}
	*v = Versions(n)
	return nil
}

// Sync names one selected list, its source and an explicit destination.
type Sync struct {
	Reads       string            `yaml:"reads"`
	Query       string            `yaml:"query"`
	LastDays    Days              `yaml:"last_complete_days"`
	Collection  string            `yaml:"collection"`
	DateField   string            `yaml:"date_field"`
	Key         []string          `yaml:"key"`
	Fields      map[string]string `yaml:"fields"`
	RequireRows bool              `yaml:"require_rows"`
	Destination string            `yaml:"destination"`
	Keep        Versions          `yaml:"keep_versions"`
}

// Sync reads a local sync definition. Access to the definition alone does
// not establish the caller's access to the data.
func (w Workspace) Sync(name string) (Sync, error) {
	var s Sync
	if !validName.MatchString(name) {
		return s, errors.New("sync names use lowercase letters, numbers and dashes")
	}
	path := filepath.Join("syncs", name+".yaml")
	if err := w.read(path, &s); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return s, fmt.Errorf("no sync at %s", path)
		}
		return s, err
	}
	switch {
	case (s.Reads == "") == (s.Query == ""):
		return s, fmt.Errorf("%s: choose one input, reads or query", path)
	case s.Reads != "" && !validName.MatchString(s.Reads), s.Query != "" && !validName.MatchString(s.Query):
		return s, fmt.Errorf("%s: invalid input name", path)
	case s.Reads != "" && s.LastDays != 0:
		return s, fmt.Errorf("%s: last_complete_days requires a saved query", path)
	case s.DateField != "" && (s.Query == "" || s.LastDays == 0 || !slices.Contains(s.Key, s.DateField)):
		return s, fmt.Errorf("%s: date_field requires a query, last_complete_days and a key including that field", path)
	case s.Destination != "local":
		return s, fmt.Errorf("%s: use destination: local to keep private copies in .dipper/data", path)
	case item.Identity(s.Collection) == "" || len(s.Key) == 0:
		return s, fmt.Errorf("%s: supply a collection and a list of key fields", path)
	}
	seen := map[string]bool{}
	for _, field := range s.Key {
		if item.Identity(field) == "" || seen[field] {
			return s, fmt.Errorf("%s: key fields must be distinct and nonempty", path)
		}
		seen[field] = true
	}
	if s.Fields != nil {
		schema := model.Schema{Fields: s.Fields, Key: s.Key}
		if err := schema.Validate(); err != nil {
			return s, fmt.Errorf("%s: %w", path, err)
		}
		if s.DateField != "" && s.Fields[s.DateField] != "text" {
			return s, fmt.Errorf("%s: date_field must be declared as text", path)
		}
	}
	if s.Keep == 0 {
		s.Keep = 30
	}
	return s, nil
}

// SyncNames lists definition names in filename order.
func (w Workspace) SyncNames() ([]string, error) { return w.names("syncs") }
