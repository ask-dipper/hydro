package broker

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/user"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/ask-dipper/dipper/internal/reorder"
	"github.com/ask-dipper/dipper/internal/stock"
)

// Request is a job as the workspace defines it. It carries no evidence, because
// the owner's process does its own read.
type Request struct {
	Job        string     `json:"job"`
	Collection string     `json:"collection"`
	Rule       stock.Rule `json:"rule,omitzero"`
	// Reorder is set only for a reorder job, which has no rule. Changes are the
	// caller's own quantities, by SKU.
	Reorder *reorder.Settings `json:"reorder,omitempty"`
	Changes map[string]Change `json:"changes,omitempty"`
	// ID is the caller's own name for this request. If it isn't empty, asking
	// again returns the first answer.
	ID string `json:"id,omitempty"`
}

// answered keeps every proposal made for one request with an ID.
type answered struct {
	Caller    string     `json:"caller"`
	Request   Request    `json:"request"`
	Proposals []Proposal `json:"proposals"`
}

// Proposal is one suggested removal, or one order, and everything a reviewer needs to judge
// it. A saved proposal never changes.
type Proposal struct {
	ID         string     `json:"id"`
	Proposed   time.Time  `json:"proposed"`
	Proposer   Caller     `json:"proposer"`
	Request    string     `json:"request,omitempty"`
	Job        string     `json:"job"`
	Rule       stock.Rule `json:"rule,omitzero"`
	Source     string     `json:"source"`
	RemoveFrom stock.Item `json:"remove_from_collection,omitzero"`
	// Product is the target, with the counts that were read.
	Product stock.Product `json:"product,omitzero"`
	// Order and Collection are set only for an order, which has no single product.
	Order      *Order     `json:"order,omitempty"`
	Collection stock.Item `json:"collection,omitzero"`
	Started    time.Time  `json:"read_started"`
	Finished   time.Time  `json:"read_finished"`
	Reasons    []string   `json:"reasons"`
	// Decision is saved apart from the proposal. Nil means nobody has decided.
	Decision *Decision `json:"decision,omitempty"`
	// Attempt is saved before the store is asked to make the change, and Outcome
	// once it is certain. An attempt without an outcome is unknown.
	Attempt *Attempt `json:"attempt,omitempty"`
	Outcome *Outcome `json:"outcome,omitempty"`
	// Repeated is set only when answering an apply that was already finished, so
	// it did nothing. It is never saved.
	Repeated bool `json:"repeated,omitzero"`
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
	Because string    `json:"because,omitzero"`
	By      Caller    `json:"by"`
}

const ownerSocket = "owner.sock"

// OwnerSocket is where the owner's connection is, inside the private folder.
func OwnerSocket(records string) string { return filepath.Join(records, ownerSocket) }

var proposalID = regexp.MustCompile(`^[a-z2-7]{10}$`)

// Records keeps proposals in the owner's folder, one file each.
type Records struct {
	root  *os.Root
	owner Caller
	// applying lets one change through at a time.
	applying sync.Mutex
	// proposing stops two runs at once from proposing the same change twice.
	proposing sync.Mutex
	// budget is the most one order may cost, in hundredths. Zero means no orders.
	budget int
}

// AllowOrders lets orders up to this cost be proposed and written.
func (r *Records) AllowOrders(budget int) { r.budget = budget }

// OpenRecords creates the folder if needed. It refuses one that other accounts
// can open, because reaching the owner's connection inside it proves who the
// caller is.
func OpenRecords(dir string) (*Records, error) {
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
	return &Records{root: root, owner: Caller{account.Username, "used the connection that only this account can open"}}, nil
}

// Close releases the folder.
func (r *Records) Close() error { return r.root.Close() }

// propose saves every removal the job suggests. A request with an ID is answered
// once: the whole answer is saved before any proposal in it, so a repeat can
// finish what an interruption left.
func (r *Records) propose(ctx context.Context, source Source, caller Caller, req Request) ([]Proposal, error) {
	if len(req.ID) > maxRequestID {
		return nil, fmt.Errorf("a request ID can have at most %d characters", maxRequestID)
	}
	r.proposing.Lock()
	defer r.proposing.Unlock()
	if req.ID == "" {
		proposals, err := r.judge(ctx, source, caller, req)
		if err != nil {
			return nil, err
		}
		return proposals, r.saveAll(proposals)
	}

	name := requestFile(caller.Name, req)
	var first answered
	err := r.read(name, &first)
	if errors.Is(err, fs.ErrNotExist) {
		proposals, judgeErr := r.judge(ctx, source, caller, req)
		if judgeErr != nil {
			return nil, judgeErr
		}
		err = r.create(name, answered{caller.Name, req, proposals})
		if err != nil && !errors.Is(err, fs.ErrExist) {
			return nil, fmt.Errorf("could not save the request: %w", err)
		}
		// If the same request arrived twice at once, both use the one saved first.
		err = r.read(name, &first)
	}
	if err != nil {
		return nil, err
	}
	if !reflect.DeepEqual(first.Request, req) {
		return nil, fmt.Errorf("the job %q, or its changes, are not the same as in request %q; use a new request ID", req.Job, req.ID)
	}
	return first.Proposals, r.saveAll(first.Proposals)
}

func (r *Records) saveAll(proposals []Proposal) error {
	for i, p := range proposals {
		// A repeated request finds its proposals already there.
		if err := r.create(p.ID+".json", p); err != nil && !errors.Is(err, fs.ErrExist) {
			return fmt.Errorf("could not save proposal %s; %d saved before it: %w", p.ID, i, err)
		}
	}
	return nil
}

// proposals returns every saved proposal.
func (r *Records) proposals() ([]Proposal, error) {
	files, err := fs.Glob(r.root.FS(), "*.json")
	if err != nil {
		return nil, err
	}
	var all []Proposal
	for _, file := range files {
		id := strings.TrimSuffix(file, ".json")
		if !proposalID.MatchString(id) {
			continue // Another kind of record.
		}
		p, err := r.load(id)
		if err != nil {
			return nil, err
		}
		all = append(all, p)
	}
	return all, nil
}

// rejectionLasts is how long the owner's no answers the same suggestion.
const rejectionLasts = 30 * 24 * time.Hour

// settled reports whether an earlier proposal still answers for a new one like
// it: nobody has decided on it, or the owner recently said no.
func (p Proposal) settled() bool {
	return p.Decision == nil || p.Decision.Outcome == Rejected && time.Since(p.Decision.Decided) < rejectionLasts
}

// judge reads the store and applies the rule. It saves nothing. A change that
// was already proposed keeps its proposal, unless that is over and done with.
func (r *Records) judge(ctx context.Context, source Source, caller Caller, req Request) ([]Proposal, error) {
	if req.Reorder != nil {
		return r.plan(ctx, source, caller, req)
	}
	snapshot, err := source.Stock(ctx)
	if err != nil {
		return nil, err
	}
	if snapshot.Collection.ID != req.Collection {
		return nil, fmt.Errorf("the job's collection is not the one its owner allowed, %s", snapshot.Collection.ID)
	}
	earlier, err := r.proposals()
	if err != nil {
		return nil, err
	}
	proposals := []Proposal{}
	for _, product := range snapshot.Products {
		soldOut, reasons := req.Rule.Judge(product)
		if !soldOut {
			continue
		}
		if i := slices.IndexFunc(earlier, func(p Proposal) bool {
			return p.Order == nil && p.settled() && p.Product.ID == product.ID && p.Source == snapshot.Source && p.RemoveFrom.ID == snapshot.Collection.ID && p.Rule == req.Rule
		}); i >= 0 {
			proposals = append(proposals, earlier[i])
			continue
		}
		proposals = append(proposals, Proposal{
			ID: strings.ToLower(rand.Text()[:10]), Proposed: time.Now().UTC(), Proposer: caller, Request: req.ID,
			Job: req.Job, Rule: req.Rule, Source: snapshot.Source, RemoveFrom: snapshot.Collection, Product: product,
			Started: snapshot.Started, Finished: snapshot.Finished, Reasons: reasons,
		})
	}
	return proposals, nil
}

// decide saves the owner's answer. The proposal itself is never rewritten.
func (r *Records) decide(id string, req decisionRequest) (Proposal, error) {
	outcome := req.Outcome
	if outcome != Approved && outcome != Rejected {
		return Proposal{}, errors.New("the decision must be approved or rejected")
	}
	if len(req.Because) > maxWhy {
		return Proposal{}, fmt.Errorf("a reason can have at most %d characters", maxWhy)
	}
	p, err := r.load(id)
	if err != nil {
		return Proposal{}, err
	}
	if p.Decision == nil {
		err = r.create(decisionFile(id), Decision{outcome, time.Now().UTC(), req.Because, r.owner})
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

const maxRequestID = 200

// requestFile hashes the names, because a caller chooses them.
func requestFile(caller string, req Request) string {
	return fmt.Sprintf("%x.request.json", sha256.Sum256(fmt.Appendf(nil, "%q %q %q", caller, req.Job, req.ID)))
}

// create writes a whole file or none, and never replaces one.
func (r *Records) create(name string, value any) error {
	raw, err := json.Marshal(value, jsontext.WithIndent("  "))
	if err != nil {
		return err
	}
	return r.createRaw(name, append(raw, '\n'))
}

func (r *Records) createRaw(name string, raw []byte) error {
	draft := "." + rand.Text()
	file, err := r.root.OpenFile(draft, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, err = file.Write(raw)
	if err = errors.Join(err, file.Sync(), file.Close()); err == nil {
		err = r.root.Link(draft, name)
	}
	// A leftover draft is harmless: nothing reads it.
	_ = r.root.Remove(draft)
	if err != nil {
		return err
	}
	// Without this, losing power could lose the new name.
	folder, err := r.root.Open(".")
	if err != nil {
		return err
	}
	return errors.Join(folder.Sync(), folder.Close())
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
	case p.ID != id || p.Decision != nil || p.Attempt != nil || p.Outcome != nil:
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
	return p, r.loadAttempt(&p)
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
