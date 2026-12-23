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
	Proposer   string     `json:"proposer"`
	Job        string     `json:"job"`
	Rule       stock.Rule `json:"rule"`
	Source     string     `json:"source"`
	RemoveFrom stock.Item `json:"remove_from_collection"`
	// Product is the target, with the counts that were read.
	Product  stock.Product `json:"product"`
	Started  time.Time     `json:"read_started"`
	Finished time.Time     `json:"read_finished"`
	Reasons  []string      `json:"reasons"`
}

var proposalID = regexp.MustCompile(`^[a-z2-7]{10}$`)

// Records keeps proposals in the owner's folder, one file each.
type Records struct {
	root     *os.Root
	proposer string
}

// OpenRecords creates the folder if needed. Proposals name the socket they
// arrived through, because the caller's identity is not checked.
func OpenRecords(dir, socket string) (*Records, error) {
	socket, err := filepath.Abs(socket)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	return &Records{root, "someone using " + socket + " (identity not checked)"}, nil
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
			ID: strings.ToLower(rand.Text()[:10]), Proposed: time.Now().UTC(), Proposer: r.proposer,
			Job: req.Job, Rule: req.Rule, Source: snapshot.Source, RemoveFrom: snapshot.Collection, Product: product,
			Started: snapshot.Started, Finished: snapshot.Finished, Reasons: reasons,
		}
		if err := r.save(p); err != nil {
			return nil, fmt.Errorf("could not save the proposal for %s; %d saved before it: %w", product.ID, len(saved), err)
		}
		saved = append(saved, p)
	}
	return saved, nil
}

func (r *Records) save(p Proposal) error {
	raw, err := json.Marshal(p, jsontext.WithIndent("  "))
	if err != nil {
		return err
	}
	name := p.ID + ".json"
	file, err := r.root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, err = file.Write(append(raw, '\n'))
	if err = errors.Join(err, file.Sync(), file.Close()); err != nil {
		return errors.Join(err, r.root.Remove(name))
	}
	return nil
}

func (r *Records) load(id string) (Proposal, error) {
	if !proposalID.MatchString(id) {
		return Proposal{}, fmt.Errorf("no proposal %q", id)
	}
	raw, err := r.root.ReadFile(id + ".json")
	if errors.Is(err, fs.ErrNotExist) {
		return Proposal{}, fmt.Errorf("no proposal %q", id)
	}
	if err != nil {
		return Proposal{}, err
	}
	var p Proposal
	if err := json.Unmarshal(raw, &p); err != nil || p.ID != id {
		return Proposal{}, fmt.Errorf("the record of proposal %q is damaged", id)
	}
	return p, nil
}
