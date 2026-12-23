package broker

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"slices"
	"strings"
	"time"

	"github.com/ask-dipper/dipper/internal/stock"
)

// Attempt records that a change was about to be sent.
type Attempt struct {
	Started time.Time `json:"started"`
	By      Caller    `json:"by"`
}

// The results that Dipper can be certain of.
const (
	Removed = "removed"
	Refused = "refused"
	Written = "written" // An order's file.
)

// Outcome is what certainly happened, and how Dipper knows.
type Outcome struct {
	Result   string    `json:"result"`
	Checked  time.Time `json:"checked"`
	Evidence string    `json:"evidence"`
}

func attemptFile(id string) string { return id + ".attempt.json" }
func outcomeFile(id string) string { return id + ".outcome.json" }

// Shopify can accept a removal before it is visible.
const (
	looks     = 5
	lookPause = time.Second
)

// apply sends an approved change to the store at most once, ever. It saves the
// attempt first, so after an interruption it only checks what happened.
func (r *Records) apply(ctx context.Context, source Source, id string) (Proposal, error) {
	r.applying.Lock()
	defer r.applying.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()

	p, err := r.load(id)
	if err != nil {
		return Proposal{}, err
	}
	switch {
	case p.Decision == nil:
		return Proposal{}, fmt.Errorf("proposal %q has not been approved", id)
	case p.Decision.Outcome != Approved:
		return Proposal{}, fmt.Errorf("proposal %q was %s", id, p.Decision.Outcome)
	case p.Outcome != nil:
		p.Repeated = true
		return p, nil
	}
	connection, err := source.Connection(ctx)
	if err != nil {
		return Proposal{}, err
	}
	collection := p.RemoveFrom.ID
	if p.Order != nil {
		collection = p.Collection.ID
	}
	if connection.Source != p.Source || connection.Collection.ID != collection {
		return Proposal{}, fmt.Errorf("proposal %q is for %s in %s, which is not what 'dipper serve' is connected to", id, collection, p.Source)
	}
	if p.Order != nil {
		return r.writeOrder(ctx, source, p)
	}
	if p.Attempt != nil {
		return r.settle(ctx, source, p, 1, "a later check found that the product is not in the collection")
	}

	send, err := r.recheck(ctx, source, p)
	if err != nil {
		return Proposal{}, fmt.Errorf("nothing was sent to the store: %w", err)
	}
	p.Attempt = &Attempt{time.Now().UTC(), r.owner}
	if err := r.create(attemptFile(id), p.Attempt); err != nil {
		return Proposal{}, fmt.Errorf("nothing was sent to the store, because the attempt could not be saved: %w", err)
	}
	err = send(ctx)
	if refused, ok := errors.AsType[stock.NotDone](err); ok {
		return r.finish(p, Outcome{Refused, time.Now().UTC(), refused.Error()})
	}
	if err != nil {
		return r.settle(ctx, source, p, 1, "the store's answer was lost, but the product is no longer in the collection")
	}
	return r.settle(ctx, source, p, looks, "the store accepted the change, and the product is no longer in the collection")
}

// recheck applies the approved rule to the stock as it is now.
func (r *Records) recheck(ctx context.Context, source Source, p Proposal) (func(context.Context) error, error) {
	send, err := source.Removal(ctx, p.Product.ID)
	if err != nil {
		return nil, err
	}
	snapshot, err := source.Stock(ctx)
	if err != nil {
		return nil, err
	}
	i := slices.IndexFunc(snapshot.Products, func(now stock.Product) bool { return now.ID == p.Product.ID })
	if i < 0 {
		return nil, errors.New("the product is no longer in the collection")
	}
	if soldOut, reasons := p.Rule.Judge(snapshot.Products[i]); !soldOut {
		return nil, fmt.Errorf("the product is no longer sold out: %s", strings.Join(reasons, "; "))
	}
	return send, nil
}

// settle reads the store to learn what an attempt did. A product that is still
// there proves nothing, because the store may not have acted yet.
func (r *Records) settle(ctx context.Context, source Source, p Proposal, tries int, evidence string) (Proposal, error) {
	for try := range tries {
		if try > 0 {
			select {
			case <-ctx.Done():
			case <-time.After(lookPause):
			}
		}
		// If this read fails, the outcome stays unknown.
		if present, err := source.Has(ctx, p.Product.ID); err == nil && !present {
			return r.finish(p, Outcome{Removed, time.Now().UTC(), evidence})
		}
	}
	return p, nil
}

func (r *Records) finish(p Proposal, o Outcome) (Proposal, error) {
	if err := r.create(outcomeFile(p.ID), o); err != nil {
		return Proposal{}, fmt.Errorf("the change was %s, but that could not be saved: %w", o.Result, err)
	}
	p.Outcome = &o
	return p, nil
}

func (r *Records) loadAttempt(p *Proposal) error {
	var a Attempt
	switch err := r.read(attemptFile(p.ID), &a); {
	case errors.Is(err, fs.ErrNotExist):
		return nil
	case err != nil:
		return err
	}
	p.Attempt = &a
	var o Outcome
	switch err := r.read(outcomeFile(p.ID), &o); {
	case errors.Is(err, fs.ErrNotExist):
		return nil
	case err != nil:
		return err
	case o.Result != Removed && o.Result != Refused && o.Result != Written:
		return fmt.Errorf("the record %s is damaged", outcomeFile(p.ID))
	}
	p.Outcome = &o
	return nil
}
