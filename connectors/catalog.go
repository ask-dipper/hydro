// Package connectors lists the read-only connectors shipped with Dipper.
package connectors

import (
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/ask-dipper/dipper/connectors/shopify"
)

// Setup describes one simulated account. The CLI owns credential handling.
type Setup interface {
	Prompt() string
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
