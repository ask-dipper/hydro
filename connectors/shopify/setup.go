// Package shopify simulates account verification. It never contacts a store.
package shopify

import (
	"errors"
	"slices"
)

// Config identifies a demo store and the data it may read.
type Config struct {
	Type       string   `yaml:"type"`
	Simulation bool     `yaml:"simulation"`
	Store      string   `yaml:"store"`
	Reads      []string `yaml:"reads"`
}

var required = []string{"products", "inventory", "orders"}

// Prompt lists the supported demo accounts.
func (*Config) Prompt() string {
	return "Store domain [example-shop.myshopify.com or outlet.myshopify.com]: "
}

// Resources lists the requested reads.
func (c *Config) Resources() []string { return c.Reads }

// Address identifies the store.
func (c *Config) Address() string { return c.Store }

// Configure sets the defaults for a new connection.
func (c *Config) Configure(domain string) {
	*c = Config{Type: "shopify", Simulation: true, Store: domain, Reads: slices.Clone(required)}
}

// Validate refuses live accounts and unsupported access.
func (c *Config) Validate() error {
	if c.Type != "shopify" || !c.Simulation {
		return errors.New("only simulated Shopify connections are supported; set simulation: true")
	}
	if c.Store != "example-shop.myshopify.com" && c.Store != "outlet.myshopify.com" {
		return errors.New("use example-shop.myshopify.com or outlet.myshopify.com, not a real store")
	}
	if len(c.Reads) != len(required) {
		return errors.New("expected reads: [products, inventory, orders]")
	}
	for _, name := range required {
		if !slices.Contains(c.Reads, name) {
			return errors.New("expected reads: [products, inventory, orders]")
		}
	}
	return nil
}

// DemoToken gives the user a public test value to type.
func (c *Config) DemoToken() string {
	if c.Store == "outlet.myshopify.com" {
		return "demo-outlet"
	}
	return "demo-shop"
}

// CheckAccess uses fixed responses so the whole setup can be tried offline.
func (c *Config) CheckAccess(token string) (string, error) {
	if err := c.Validate(); err != nil {
		return "", err
	}
	switch token {
	case "demo-write":
		return "", errors.New("write access refused; use a read-only token")
	case "demo-limited":
		return "", errors.New("missing inventory access; use a token with all required reads")
	case "demo-unknown":
		return "", errors.New("could not verify permissions")
	case c.DemoToken():
		if c.Store == "outlet.myshopify.com" {
			return "Example Outlet", nil
		}
		return "Example Shop", nil
	default:
		return "", errors.New("invalid demo token for this store")
	}
}
