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
	return Plan{
		Connection: name,
		ActionName: actionName,
		Action:     action,
		Limits:     limits.Stricter(action.Limits, r.Limits),
		Items:      jsonfile.Collection{Path: conn.Path, Name: action.Collection(), Key: action.Key(), Adding: action.Add != ""},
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

// Propose runs the routine's script and checks its proposals. It changes
// nothing.
func Propose(ctx context.Context, w workspace.Workspace, r workspace.Routine, stderr io.Writer) (Plan, []Proposal, error) {
	plan, err := Prepare(w, r)
	if err != nil {
		return plan, nil, err
	}
	source, err := w.Connection(r.Reads)
	if err != nil {
		return plan, nil, err
	}
	notes, err := w.Notes(r.Notes)
	if err != nil {
		return plan, nil, err
	}
	data, err := os.ReadFile(source.Path)
	if err != nil {
		return plan, nil, err
	}
	// Read before the script runs, so proposals are checked against what it saw.
	items, err := plan.Items.Items()
	if err != nil {
		return plan, nil, err
	}

	var stdout bytes.Buffer
	cmd := exec.CommandContext(ctx, "sh", "-c", r.Run) //nolint:gosec // running the workspace's script is the point
	cmd.Dir = filepath.Join(w.Dir, "routines")
	cmd.Stdin, cmd.Stdout, cmd.Stderr = bytes.NewReader(data), &stdout, stderr
	if err := cmd.Run(); err != nil {
		return plan, nil, fmt.Errorf("the script failed (%s): %w", r.Run, err)
	}
	proposals, err := parse(stdout.Bytes())
	if err != nil {
		return plan, nil, fmt.Errorf("the script's answer can't be used (%s): %w", r.Run, err)
	}
	for i := range proposals {
		p := &proposals[i]
		p.Note = notes[p.Name]
		now := items[item.Identity(p.Name)]
		p.Before = plan.Relevant(now)
		p.Blocked = plan.Check(p.Name, now, p.Set)
	}
	return plan, proposals, nil
}

func parse(out []byte) ([]Proposal, error) {
	var answer struct {
		Proposals *[]Proposal `json:"proposals"`
	}
	dec := json.NewDecoder(bytes.NewReader(out))
	dec.UseNumber()
	dec.DisallowUnknownFields()
	if err := dec.Decode(&answer); err != nil {
		return nil, fmt.Errorf("expected JSON with a list of proposals: %w", err)
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return nil, errors.New("expected nothing after the JSON")
	}
	if answer.Proposals == nil {
		return nil, errors.New(`"proposals" is missing`)
	}
	seen := map[string]bool{}
	for _, p := range *answer.Proposals {
		switch {
		case item.Identity(p.Name) == "" || p.Name != strings.TrimSpace(p.Name):
			return nil, fmt.Errorf("every proposal needs a name, without spaces around it (found %q)", p.Name)
		case seen[item.Identity(p.Name)]:
			return nil, fmt.Errorf("%s has more than one proposal", p.Name)
		case len(p.Set) == 0:
			return nil, fmt.Errorf(`%s: "set" is missing`, p.Name)
		case p.Reason == "" || p.Expected == "":
			return nil, fmt.Errorf(`%s: "reason" and "expected" are both needed`, p.Name)
		}
		for field, value := range p.Set {
			if !item.Usable(value) {
				return nil, fmt.Errorf("%s: %q must be text, true, false, null or a plain number", p.Name, field)
			}
		}
		seen[item.Identity(p.Name)] = true
	}
	return *answer.Proposals, nil
}
