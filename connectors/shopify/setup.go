// Package shopify provides simulated and live read-only store access.
package shopify

import (
	"errors"
	"regexp"
	"slices"
)

// Config identifies a store and the data it may read.
type Config struct {
	Type       string   `yaml:"type"`
	Simulation bool     `yaml:"simulation"`
	Store      string   `yaml:"store"`
	Reads      []string `yaml:"reads"`
}

var required = []string{"products", "inventory", "orders"}

// Kind names the connector.
func (c *Config) Kind() string { return c.Type }

// Simulated distinguishes a demo from a live account.
func (c *Config) Simulated() bool { return c.Simulation }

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

var storeDomain = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$`)

// ConfigureLive requests only the resources supported by live queries.
func (c *Config) ConfigureLive(domain string, resources []string) {
	if len(resources) == 0 {
		resources = []string{"products", "inventory"}
	}
	*c = Config{Type: "shopify", Store: domain, Reads: slices.Clone(resources)}
}

// Validate restricts live traffic to a single canonical Shopify hostname.
func (c *Config) Validate() error {
	if c.Type != "shopify" {
		return errors.New("expected a Shopify connection")
	}
	if !c.Simulation {
		if !storeDomain.MatchString(c.Store) || c.Store == "example-shop.myshopify.com" || c.Store == "outlet.myshopify.com" {
			return errors.New("use your store's lowercase myshopify.com domain without a scheme, path or port")
		}
		count := 2
		if c.salesEnabled() {
			count++
		}
		if len(c.Reads) != count || !slices.Contains(c.Reads, "products") || !slices.Contains(c.Reads, "inventory") {
			return errors.New("live reads must be products,inventory or products,inventory,orders")
		}
		return nil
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

func (c *Config) salesEnabled() bool { return slices.Contains(c.Reads, "orders") }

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
	if !c.Simulation {
		return "", errors.New("live access needs separate authorization")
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
