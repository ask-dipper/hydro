package broker

import (
	"context"
	"crypto/rand"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/user"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/ask-dipper/dipper/internal/stock"
)

// Request is a job as the workspace defines it. It carries no evidence, because
// the owner's process does its own read.
type Request struct {
	Job        string     `json:"job"`
	Collection string     `json:"collection"`
	Rule       stock.Rule `json:"rule"`
}

// Proposal is one suggested removal and everything a reviewer needs to judge
// it. A saved proposal never changes.
type Proposal struct {
	ID         string     `json:"id"`
	Proposed   time.Time  `json:"proposed"`
	Proposer   Caller     `json:"proposer"`
	Job        string     `json:"job"`
	Rule       stock.Rule `json:"rule"`
	Source     string     `json:"source"`
	RemoveFrom stock.Item `json:"remove_from_collection"`
	// Product is the target, with the counts that were read.
	Product  stock.Product `json:"product"`
	Started  time.Time     `json:"read_started"`
	Finished time.Time     `json:"read_finished"`
	Reasons  []string      `json:"reasons"`
	// Decision is saved apart from the proposal. Nil means nobody has decided.
	Decision *Decision `json:"decision,omitempty"`
}

// Caller is who asked for something, and how the owner's process knows.
type Caller struct {
	Name  string `json:"name"`
	Proof string `json:"proof"`
}

// The two answers a reviewer can give.
const (
	Approved = "approved"
	Rejected = "rejected"
)

// Decision is a reviewer's answer to one proposal. The first one is final.
type Decision struct {
	Outcome string    `json:"outcome"`
	Decided time.Time `json:"decided"`
	By      Caller    `json:"by"`
}

const ownerSocket = "owner.sock"

// OwnerSocket is where the owner's connection is, inside the private folder.
func OwnerSocket(records string) string { return filepath.Join(records, ownerSocket) }

var proposalID = regexp.MustCompile(`^[a-z2-7]{10}$`)

// Records keeps proposals in the owner's folder, one file each.
type Records struct {
	root             *os.Root
	workspace, owner Caller
}

// OpenRecords creates the folder if needed. It refuses one that other accounts
// can open, because reaching the owner's connection inside it proves who the
// caller is. Any workspace can use the other socket, which proves nothing.
func OpenRecords(dir, socket string) (*Records, error) {
	socket, err := filepath.Abs(socket)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	account, err := user.Current()
	if err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	info, err := root.Stat(".")
	if err == nil && info.Mode().Perm()&0o077 != 0 {
		err = fmt.Errorf("other accounts can open %s; make it private with 'chmod 700', then try again", dir)
	}
	if err != nil {
		return nil, errors.Join(err, root.Close())
	}
	return &Records{
		root:      root,
		workspace: Caller{"unknown", "used the workspace connection " + socket},
		owner:     Caller{account.Username, "used the connection that only this account can open"},
	}, nil
}

// Close releases the folder.
func (r *Records) Close() error { return r.root.Close() }

// propose reads the store, applies the rule and saves every removal it suggests.
func (r *Records) propose(ctx context.Context, source Source, req Request) ([]Proposal, error) {
	snapshot, err := source.Stock(ctx)
	if err != nil {
		return nil, err
	}
	if snapshot.Collection.ID != req.Collection {
		return nil, fmt.Errorf("the job's collection is not the one its owner allowed, %s", snapshot.Collection.ID)
	}
	saved := []Proposal{}
	for _, product := range snapshot.Products {
		soldOut, reasons := req.Rule.Judge(product)
		if !soldOut {
			continue
		}
		p := Proposal{
			ID: strings.ToLower(rand.Text()[:10]), Proposed: time.Now().UTC(), Proposer: r.workspace,
			Job: req.Job, Rule: req.Rule, Source: snapshot.Source, RemoveFrom: snapshot.Collection, Product: product,
			Started: snapshot.Started, Finished: snapshot.Finished, Reasons: reasons,
		}
		if err := r.create(p.ID+".json", p); err != nil {
			return nil, fmt.Errorf("could not save the proposal for %s; %d saved before it: %w", product.ID, len(saved), err)
		}
		saved = append(saved, p)
	}
	return saved, nil
}

// decide saves the owner's answer. The proposal itself is never rewritten.
func (r *Records) decide(id, outcome string) (Proposal, error) {
	if outcome != Approved && outcome != Rejected {
		return Proposal{}, errors.New("the decision must be approved or rejected")
	}
	p, err := r.load(id)
	if err != nil {
		return Proposal{}, err
	}
	if p.Decision == nil {
		err = r.create(decisionFile(id), Decision{outcome, time.Now().UTC(), r.owner})
		if err != nil && !errors.Is(err, fs.ErrExist) {
			return Proposal{}, fmt.Errorf("could not save the decision: %w", err)
		}
		saved := err == nil
		if p, err = r.load(id); err != nil || saved {
			return p, err
		}
	}
	return Proposal{}, fmt.Errorf("proposal %q was already %s at %s, and that is final", id, p.Decision.Outcome, p.Decision.Decided.Format(time.RFC3339))
}

func decisionFile(id string) string { return id + ".decision.json" }

// create writes a whole file or none, and never replaces one.
func (r *Records) create(name string, value any) error {
	raw, err := json.Marshal(value, jsontext.WithIndent("  "))
	if err != nil {
		return err
	}
	draft := "." + rand.Text()
	file, err := r.root.OpenFile(draft, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, err = file.Write(append(raw, '\n'))
	if err = errors.Join(err, file.Sync(), file.Close()); err == nil {
		err = r.root.Link(draft, name)
	}
	// A leftover draft is harmless: nothing reads it.
	_ = r.root.Remove(draft)
	return err
}

func (r *Records) load(id string) (Proposal, error) {
	missing := fmt.Errorf("no proposal %q", id)
	if !proposalID.MatchString(id) {
		return Proposal{}, missing
	}
	var p Proposal
	switch err := r.read(id+".json", &p); {
	case errors.Is(err, fs.ErrNotExist):
		return Proposal{}, missing
	case err != nil:
		return Proposal{}, err
	case p.ID != id || p.Decision != nil:
		return Proposal{}, fmt.Errorf("the record %s.json is damaged", id)
	}
	var d Decision
	switch err := r.read(decisionFile(id), &d); {
	case errors.Is(err, fs.ErrNotExist):
		return p, nil
	case err != nil:
		return Proposal{}, err
	case d.Outcome != Approved && d.Outcome != Rejected:
		return Proposal{}, fmt.Errorf("the record %s is damaged", decisionFile(id))
	}
	p.Decision = &d
	return p, nil
}

func (r *Records) read(name string, into any) error {
	raw, err := r.root.ReadFile(name)
	if err != nil {
		return err
	}
	if json.Unmarshal(raw, into) != nil {
		return fmt.Errorf("the record %s is damaged", name)
	}
	return nil
}
