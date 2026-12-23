// Package stock holds what was read from a store and decides what is sold out.
// It knows nothing about any particular store.
package stock

import "time"

// Item names something in the store by its stable ID.
type Item struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// Connection describes what an owner has allowed.
type Connection struct {
	Source     string   `json:"source"`
	Collection Item     `json:"collection"`
	Access     []string `json:"access"`
	// CanRemove means the owner lets Dipper remove products from the collection.
	CanRemove bool `json:"can_remove"`
}

// NotDone means a change certainly didn't happen. After any other error, it
// might have.
type NotDone string

func (e NotDone) Error() string { return string(e) }

// Snapshot is one read of a collection. Unless Complete is true, it must not
// be used: a missing product or count could change the answer.
type Snapshot struct {
	Source     string    `json:"source"`
	Collection Item      `json:"collection"`
	Started    time.Time `json:"started"`
	Finished   time.Time `json:"finished"`
	Complete   bool      `json:"complete"`
	Products   []Product `json:"products"`
}

// Product is a member of the collection with every variant it is sold in.
type Product struct {
	Item
	// CreatedAt is read only with sales, as are SKU, UnitCost and Incoming below.
	CreatedAt time.Time `json:"created_at,omitzero"`
	Variants  []Variant `json:"variants"`
}

// Variant is one size, colour or other version of a product.
type Variant struct {
	Item
	// Preorder means the store accepts orders when none is available.
	Preorder bool    `json:"preorder"`
	Counts   []Count `json:"counts"`
	SKU      string  `json:"sku,omitzero"`
	// UnitCost is in hundredths of the store's currency. Nil means none is known.
	UnitCost *int `json:"unit_cost,omitzero"`
}

// Count is the stock at one location. A nil Available means the store gave no
// count, which is different from zero.
type Count struct {
	Location  Item `json:"location"`
	Available *int `json:"available"`
	// Incoming is what is on its way there.
	Incoming *int `json:"incoming,omitzero"`
}
