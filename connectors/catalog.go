// Package connectors lists the read-only connectors shipped with Dipper.
package connectors

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/ask-dipper/dipper/connectors/shopify"
	"github.com/ask-dipper/dipper/connectors/sqlite"
	"github.com/ask-dipper/dipper/internal/query"
)

// Live authorizes one read-only session. Never serialize the returned reader.
type Live interface {
	ConfigureLive(address string, resources []string)
	OpenLive(context.Context, string) (query.Source, error)
}

// Settings describe the permissions a workspace requests. Some sources use
// the machine's file permissions and need no credential-handling methods.
type Settings interface {
	Simulated() bool
	Kind() string
	Validate() error
	Address() string
	Resources() []string
}

// Views reads published results by name. A caller cannot submit SQL.
type Views interface {
	Settings
	ViewsList() []string
	// ViewFields returns the declared field types without opening the file.
	ViewFields(name string) map[string]string
	OpenView(dir, name string) (query.Source, error)
}

// Setup describes one account. The CLI owns credential handling.
type Setup interface {
	Settings
	// ValidateQuery checks a document locally without reading business data or using credentials.
	ValidateQuery(context.Context, query.Request) error
	// ValidateSavedQuery allows a caller to supply the dates when they run it.
	ValidateSavedQuery(context.Context, string) error
	Prompt() string
	Configure(address string)
	DemoToken() string
	CheckAccess(token string) (string, error)
}

var catalog = map[string]func() Settings{
	"shopify": func() Settings { return &shopify.Config{} },
	"sqlite":  func() Settings { return &sqlite.Config{} },
}

// New returns empty settings for a built-in connector.
func New(kind string) (Settings, error) {
	makeSetup, ok := catalog[kind]
	if !ok {
		return nil, fmt.Errorf("unsupported connector %q. Available: %s", kind, strings.Join(slices.Sorted(maps.Keys(catalog)), ", "))
	}
	return makeSetup(), nil
}
