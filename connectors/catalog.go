// Package connectors lists the read-only connectors shipped with Dipper.
package connectors

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/ask-dipper/dipper/connectors/shopify"
	"github.com/ask-dipper/dipper/internal/query"
)

// Live authorizes one read-only session. Never serialize the returned reader.
type Live interface {
	ConfigureLive(address string, resources []string)
	ValidateLiveQuery(context.Context, query.Request) error
	OpenLive(context.Context, string) (query.Source, error)
}

// Setup describes one account. The CLI owns credential handling.
type Setup interface {
	Prompt() string
	Simulated() bool
	Kind() string
	Configure(address string)
	Validate() error
	Address() string
	Resources() []string
	DemoToken() string
	CheckAccess(token string) (string, error)
}

var catalog = map[string]func() Setup{
	"shopify": func() Setup { return &shopify.Config{} },
}

// New returns empty settings for a built-in connector.
func New(kind string) (Setup, error) {
	makeSetup, ok := catalog[kind]
	if !ok {
		return nil, fmt.Errorf("unsupported connector %q. Available: %s", kind, strings.Join(slices.Sorted(maps.Keys(catalog)), ", "))
	}
	return makeSetup(), nil
}
