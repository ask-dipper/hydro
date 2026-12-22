// Package routine runs a routine's script and checks what it proposes.
package routine

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/jsonfile"
	"github.com/ask-dipper/dipper/internal/limits"
	"github.com/ask-dipper/dipper/internal/workspace"
)

// Plan is what a routine may do: one action, with every limit that applies.
type Plan struct {
	Connection string
	ActionName string
	Action     workspace.Action
	Limits     limits.Limits
	Items      jsonfile.Collection
	File       string // workspace-relative destination, independent of the connection name
	Target     string // which items these are, whatever the connection is called
}

// Proposal is a change a routine would like to make.
type Proposal struct {
	Name     string    `json:"name"`
	Set      item.Item `json:"set"`
	Reason   string    `json:"reason"`
	Expected string    `json:"expected"`

	// Dipper fills these in.
	Before  item.Item `json:"-"` // the fields that matter, or nil for something new
	Note    string    `json:"-"`
	Blocked []string  `json:"-"` // why it isn't allowed, or empty
}

// Prepare reads what a routine may do from the workspace as it is now.
func Prepare(w workspace.Workspace, r workspace.Routine) (Plan, error) {
	name, actionName, _ := strings.Cut(r.Proposes, ".")
	conn, err := w.Connection(name)
	if err != nil {
		return Plan{}, err
	}
	action, ok := conn.Actions[actionName]
	if !ok {
		return Plan{}, fmt.Errorf("connections/%s.yaml doesn't allow %q: list it under actions to allow it", name, actionName)
	}
	shared, err := w.SharedLimits(name, conn, action.Collection())
	if err != nil {
		return Plan{}, fmt.Errorf("cannot verify shared limits: %w", err)
	}
	return Plan{
		Connection: name,
		ActionName: actionName,
		Action:     action,
		Limits:     limits.Stricter(limits.Stricter(action.Limits, r.Limits), shared),
		Items:      jsonfile.Collection{Path: conn.Path, Name: action.Collection(), Key: action.Key(), Adding: action.Add != ""},
		File:       strings.TrimPrefix(conn.Target, "json-file:"),
		Target:     conn.Target + "#" + action.Collection(),
	}, nil
}

// Check lists the reasons a change isn't allowed. Now is the item as it is, or
// nil if there isn't one.
func (p Plan) Check(name string, now, set item.Item) []string {
	var problems []string
	for _, field := range slices.Sorted(maps.Keys(set)) {
		if !slices.Contains(p.Action.Sets, field) {
			problems = append(problems, fmt.Sprintf("%s doesn't allow setting %s", p.ActionName, item.Label(field)))
		}
	}
	if p.Action.Add != "" {
		if now != nil {
			return []string{"there is already one with this name"}
		}
		for _, field := range p.Action.Sets {
			if _, ok := set[field]; !ok && !slices.Contains(p.Action.Optional, field) {
				problems = append(problems, item.Label(field)+" is missing")
			}
		}
	} else {
		if now == nil {
			return []string{"there isn't one with this name"}
		}
		if original, _ := item.Text(now[p.Action.Key()]); original != name {
			return []string{"use the exact spelling of the existing identifier"}
		}
		same := true
		for field, value := range set {
			was, will := item.Kind(now[field]), item.Kind(value)
			if was != will && now[field] != nil && value != nil {
				problems = append(problems, fmt.Sprintf("%s is %s, and this would make it %s", item.Label(field), was, will))
			}
			same = same && now[field] == value
		}
		if same {
			problems = append(problems, "nothing would change")
		}
	}
	after := now.With(set)
	if now == nil {
		after[p.Action.Key()] = name
	}
	return append(problems, p.Limits.Check(now, after)...)
}

// Relevant picks the fields a decision depends on: those being set, shown or
// limited. If one changes before approval, the decision no longer stands.
func (p Plan) Relevant(now item.Item) item.Item {
	if now == nil {
		return nil
	}
	picked := item.Item{p.Action.Key(): now[p.Action.Key()]}
	for _, field := range slices.Concat(p.Action.Sets, p.Action.Show, slices.Collect(maps.Keys(p.Limits))) {
		if value, ok := now[field]; ok {
			picked[field] = value
		}
	}
	return picked
}

// Propose runs the routine's script on a complete input and checks its
// proposals. Scripts never need a connection handle or access token.
func (p Plan) Propose(ctx context.Context, w workspace.Workspace, r workspace.Routine, data []byte) ([]Proposal, []string, error) {
	notes, err := w.Notes(r.Notes)
	if err != nil {
		return nil, nil, err
	}
	// Read before the script runs, so proposals are checked against what it saw.
	items, err := p.Items.Items()
	if err != nil {
		return nil, nil, err
	}

	var stdout bytes.Buffer
	cmd := exec.CommandContext(ctx, "sh", "-c", r.Run) //nolint:gosec // running the workspace's script is the point
	cmd.Dir = filepath.Join(w.Dir, "routines")
	cmd.Stdin, cmd.Stdout = bytes.NewReader(data), &stdout
	// The input kind must never grant access to a parent's environment.
	// These are trusted scripts, not sandboxed programs.
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "LANG=" + os.Getenv("LANG"), "PYTHONUTF8=1"}
	var diagnostic excerpt
	if r.Reads != "" {
		cmd.Stderr = &diagnostic
	}
	if err := cmd.Run(); err != nil {
		if detail := diagnostic.detail(); detail != "" {
			return nil, nil, fmt.Errorf("the script failed (%w); details from script: %q", err, detail)
		}
		return nil, nil, fmt.Errorf("the script failed: %w", err)
	}
	proposals, skipped, err := parse(stdout.Bytes())
	if err != nil {
		if r.Reads == "" {
			return nil, nil, errors.New("the script did not return valid proposals; check its input fields and output format")
		}
		return nil, nil, fmt.Errorf("the script's answer can't be used: %w", err)
	}
	for i := range proposals {
		proposal := &proposals[i]
		proposal.Note = notes[proposal.Name]
		now := items[item.Identity(proposal.Name)]
		proposal.Before = p.Relevant(now)
		proposal.Blocked = p.Check(proposal.Name, now, proposal.Set)
	}
	return proposals, skipped, nil
}

// Keep a bounded hint from failed local scripts. Never stream control
// characters into a terminal that may be about to prompt for approval.
type excerpt []byte

// The final line of a traceback typically explains the failure. Keep one
// extra byte to distinguish an exact fit from a truncated diagnostic.
const excerptSize = 1024

func (d *excerpt) Write(p []byte) (int, error) {
	const maxBytes = excerptSize + 1
	if len(p) >= maxBytes {
		*d = append((*d)[:0], p[len(p)-maxBytes:]...)
	} else {
		if excess := len(*d) + len(p) - maxBytes; excess > 0 {
			*d = (*d)[:copy(*d, (*d)[excess:])]
		}
		*d = append(*d, p...)
	}
	return len(p), nil
}

func (d excerpt) detail() string {
	if len(d) > excerptSize {
		return "... " + strings.TrimSpace(string(d[1:]))
	}
	return strings.TrimSpace(string(d))
}

func parse(out []byte) ([]Proposal, []string, error) {
	var answer struct {
		Skipped   []string    `json:"skipped"`
		Proposals *[]Proposal `json:"proposals"`
	}
	dec := json.NewDecoder(bytes.NewReader(out))
	dec.UseNumber()
	dec.DisallowUnknownFields()
	if err := dec.Decode(&answer); err != nil {
		return nil, nil, fmt.Errorf("expected JSON with a list of proposals: %w", err)
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return nil, nil, errors.New("expected nothing after the JSON")
	}
	if answer.Proposals == nil {
		return nil, nil, errors.New(`"proposals" is missing`)
	}
	seen := map[string]bool{}
	for _, p := range *answer.Proposals {
		switch {
		case item.Identity(p.Name) == "" || p.Name != strings.TrimSpace(p.Name):
			return nil, nil, fmt.Errorf("every proposal needs a name, without spaces around it (found %q)", p.Name)
		case seen[item.Identity(p.Name)]:
			return nil, nil, fmt.Errorf("%s has more than one proposal", p.Name)
		case len(p.Set) == 0:
			return nil, nil, fmt.Errorf(`%s: "set" is missing`, p.Name)
		case p.Reason == "" || p.Expected == "":
			return nil, nil, fmt.Errorf(`%s: "reason" and "expected" are both needed`, p.Name)
		}
		for field, value := range p.Set {
			if !item.Usable(value) {
				return nil, nil, fmt.Errorf("%s: %q must be text, true, false, null or a plain number", p.Name, field)
			}
		}
		seen[item.Identity(p.Name)] = true
	}
	return *answer.Proposals, answer.Skipped, nil
}
