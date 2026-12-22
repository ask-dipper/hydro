// Package sqlite reads selected fields from already published SQLite views.
// It never accepts SQL from a query or opens the database for writing.
package sqlite

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/ask-dipper/dipper/internal/model"
	"github.com/ask-dipper/dipper/internal/query"
)

// Config grants access to explicit views and columns in a published file.
type Config struct {
	Type  string                  `yaml:"type"`
	File  string                  `yaml:"file"`
	Views map[string]model.Schema `yaml:"views"`
}

// Kind names the connector.
func (c *Config) Kind() string { return c.Type }

// Address names the file within the workspace.
func (c *Config) Address() string { return c.File }

// Simulated is false even if someone supplies an example database.
func (*Config) Simulated() bool { return false }

// Resources includes the fields, types and keys in the connection revision.
func (c *Config) Resources() []string {
	b, _ := json.Marshal(c.Views)
	return []string{string(b)}
}

// ViewsList gives the names that can be read without opening the file.
func (c *Config) ViewsList() []string { return slices.Sorted(maps.Keys(c.Views)) }

var (
	publishedFile = regexp.MustCompile(`^sources/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,126}\.(db|sqlite|sqlite3)$`)
	viewName      = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]{0,62}$`)
)

// ViewFields exposes only the public declaration for offline model checks.
func (c *Config) ViewFields(name string) map[string]string { return maps.Clone(c.Views[name].Fields) }

// Validate requires a restrictive schema before opening anything.
func (c *Config) Validate() error {
	if c.Type != "sqlite" || !publishedFile.MatchString(c.File) {
		return errors.New("use a database such as sources/report.db directly inside sources")
	}
	if len(c.Views) == 0 || len(c.Views) > 64 {
		return errors.New("declare between 1 and 64 views")
	}
	seen := map[string]bool{}
	for _, name := range c.ViewsList() {
		lower := strings.ToLower(name)
		if !viewName.MatchString(name) || strings.HasPrefix(lower, "sqlite_") || strings.HasPrefix(lower, "pragma_") || seen[lower] {
			return errors.New("use distinct simple view names without sqlite_ or pragma_ prefixes")
		}
		seen[lower] = true
		schema := c.Views[name]
		if err := schema.Validate(); err != nil {
			return fmt.Errorf("view %s: %w", name, err)
		}
		if len(schema.Key) == 0 {
			return fmt.Errorf("view %s needs a key", name)
		}
	}
	return nil
}

// OpenView binds the chosen view. Read opens the file for one observation.
func (c *Config) OpenView(dir, name string) (query.Source, error) {
	if err := c.Validate(); err != nil {
		return query.Source{}, err
	}
	schema, ok := c.Views[name]
	if !ok {
		return query.Source{}, errors.New("choose a view allowed by this connection")
	}
	return query.Source{ID: name, Name: c.File, Reader: reader{dir: dir, file: c.File, view: name, schema: schema}}, nil
}

type reader struct {
	dir, file, view string
	schema          model.Schema
}

func (reader) Today() (time.Time, error) {
	return time.Time{}, errors.New("a published view does not accept dates")
}

func (r reader) Read(ctx context.Context, request query.Request) (query.Result, error) {
	if request.Text != "" || request.From != "" || request.To != "" {
		return query.Result{}, errors.New("a published view does not accept SQL or dates")
	}
	return r.read(ctx)
}
