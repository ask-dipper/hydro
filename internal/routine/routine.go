// Package routine runs a routine's script and checks what it proposes.
package routine

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/ask-dipper/dipper/internal/item"
	"github.com/ask-dipper/dipper/internal/jsonfile"
	"github.com/ask-dipper/dipper/internal/limits"
	"github.com/ask-dipper/dipper/internal/script"
	"github.com/ask-dipper/dipper/internal/workspace"
)

// Plan is what a routine may do: one action, with every limit that applies.
type Plan struct {
	Connection string
	ActionName string
	Action     workspace.Action
	Limits     limits.Limits
	NoteFiles  []string
	SharedFrom []string // other connections contributing limits or notes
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
	if err := action.ValidateLimits(r.Limits); err != nil {
		return Plan{}, fmt.Errorf("routine limits: %w", err)
	}
	shared, err := w.SharedFor(name, conn, action)
	if err != nil {
		return Plan{}, fmt.Errorf("cannot verify shared limits: %w", err)
	}
	if err := action.ValidateLimits(shared.Limits); err != nil {
		return Plan{}, fmt.Errorf("shared limits: %w", err)
	}
	return Plan{
		Connection: name,
		ActionName: actionName,
		Action:     action,
		Limits:     limits.Stricter(limits.Stricter(action.Limits, r.Limits), shared.Limits),
		NoteFiles:  append(shared.Notes, r.Notes),
		SharedFrom: shared.From,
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
	if len(data) > 64<<20 {
		return nil, nil, errors.New("script input exceeds 64 MiB; narrow the selection or use a model")
	}
	notes, err := w.Notes(p.NoteFiles)
	if err != nil {
		return nil, nil, err
	}
	// Read before the script runs, so proposals are checked against what it saw.
	items, err := p.Items.Items()
	if err != nil {
		return nil, nil, err
	}

	cmd := script.Command{
		Program: "sh", Args: []string{"-c", r.Run}, Dir: filepath.Join(w.Dir, "routines"), MaxOutput: 1 << 20,
		// The input kind must never grant access to a parent's environment.
		Env: []string{"PATH=" + os.Getenv("PATH"), "LANG=" + os.Getenv("LANG"), "PYTHONUTF8=1"},
	}
	var diagnostic excerpt
	if r.Reads != "" {
		cmd.Stderr = &diagnostic
	}
	stdout, err := cmd.Run(ctx, data)
	switch {
	case errors.Is(err, script.ErrTooLarge):
		return nil, nil, errors.New("the script's answer exceeds 1 MiB; return a smaller batch")
	case errors.Is(err, context.DeadlineExceeded):
		return nil, nil, errors.New("the script took longer than 15 seconds; use a non-interactive script or try a smaller input")
	case errors.Is(err, context.Canceled):
		return nil, nil, errors.New("the script was interrupted")
	case err != nil:
		if detail := diagnostic.detail(); detail != "" {
			return nil, nil, fmt.Errorf("the script failed (%w); details from script: %q", err, detail)
		}
		return nil, nil, fmt.Errorf("the script failed: %w", err)
	}
	proposals, skipped, err := parse(stdout)
	if err != nil {
		if r.Reads == "" {
			return nil, nil, errors.New("the script did not return valid proposals; check its input fields and output format")
		}
		return nil, nil, fmt.Errorf("the script's answer can't be used: %w", err)
	}
	if len(proposals)+len(skipped) > 1000 {
		return nil, nil, errors.New("return at most 1,000 suggestions and skips combined; use a smaller batch")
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

// Describe the part of the answer to fix, not the decoder's Go types.
func answerError(err error) error {
	problem, ok := errors.AsType[*json.SemanticError](err)
	if !ok {
		return err
	}
	field := problem.JSONPointer
	if errors.Is(err, json.ErrUnknownName) {
		location := "in the script's answer"
		if parent := field.Parent(); parent.Parent() == "/proposals" {
			if index, err := strconv.Atoi(parent.LastToken()); err == nil {
				location = fmt.Sprintf("in proposal %d", index+1)
			}
		}
		return fmt.Errorf("unexpected field %q %s; check its spelling and capitalization", field.LastToken(), location)
	}
	if field == "" {
		return errors.New("the answer must be an object")
	}
	return fmt.Errorf("wrong kind of value at %q", field)
}

func parse(out []byte) ([]Proposal, []string, error) {
	var answer struct {
		Skipped   []string    `json:"skipped"`
		Proposals *[]Proposal `json:"proposals"`
	}
	// Strict, case-sensitive field names prevent two possible readings of a
	// proposal. Keep original numeric spellings inside set for exact limits.
	values := json.UnmarshalFunc(func(raw []byte, fields *item.Item) error {
		return item.Decode(raw, fields)
	})
	if err := json.Unmarshal(out, &answer, json.RejectUnknownMembers(true), json.WithUnmarshalers(values)); err != nil {
		return nil, nil, fmt.Errorf("expected JSON with a list of proposals: %w", answerError(err))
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
