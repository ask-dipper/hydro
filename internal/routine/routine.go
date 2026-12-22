// Package routine runs a routine's script and checks what it proposes.
package routine

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"path/filepath"

	"github.com/ask-dipper/dipper/internal/ads"
	"github.com/ask-dipper/dipper/internal/workspace"
)

// Proposal is a budget change a routine would like to make.
type Proposal struct {
	Campaign string    `json:"campaign"`
	Budget   ads.Money `json:"daily_budget"`
	Reason   string    `json:"reason"`
	Expected string    `json:"expected"`

	// Dipper fills these in.
	Current ads.Money `json:"-"`
	Note    string    `json:"-"`
	Blocked string    `json:"-"` // why limits forbid it, or empty
}

// Propose runs the routine's script and checks its proposals against the
// limits. It changes nothing.
func Propose(ctx context.Context, w workspace.Workspace, r workspace.Routine, stderr io.Writer) ([]Proposal, error) {
	conn, err := w.Connection(r.Reads)
	if err != nil {
		return nil, err
	}
	limits, allowed := conn.Actions["set-budget"]
	if !allowed {
		return nil, fmt.Errorf("connections/%s.yaml doesn't allow %q: list it under actions to allow it", r.Reads, "set-budget")
	}
	limits = limits.Stricter(r.Limits)
	notes, err := w.Notes(r.Notes)
	if err != nil {
		return nil, err
	}
	data, campaigns, err := ads.ReadFake(filepath.Join(w.Dir, conn.File))
	if err != nil {
		return nil, err
	}

	var stdout bytes.Buffer
	cmd := exec.CommandContext(ctx, "sh", "-c", r.Run) //nolint:gosec // running the workspace's script is the point
	cmd.Dir = filepath.Join(w.Dir, "routines")
	cmd.Stdin, cmd.Stdout, cmd.Stderr = bytes.NewReader(data), &stdout, stderr
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("the script failed (%s): %w", r.Run, err)
	}
	proposals, err := parse(stdout.Bytes(), campaigns)
	if err != nil {
		return nil, fmt.Errorf("the script's answer can't be used (%s): %w", r.Run, err)
	}
	for i := range proposals {
		p := &proposals[i]
		p.Note = notes[p.Campaign]
		p.Blocked = limits.Check(p.Campaign, p.Current, p.Budget)
	}
	return proposals, nil
}

func parse(out []byte, campaigns []ads.Campaign) ([]Proposal, error) {
	var answer struct {
		Proposals *[]Proposal `json:"proposals"`
	}
	dec := json.NewDecoder(bytes.NewReader(out))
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

	budgets := map[string]ads.Money{}
	for _, c := range campaigns {
		budgets[c.Name] = c.DailyBudget
	}
	seen := map[string]bool{}
	for i := range *answer.Proposals {
		p := &(*answer.Proposals)[i]
		current, known := budgets[p.Campaign]
		switch {
		case !known:
			return nil, fmt.Errorf("there is no campaign called %q", p.Campaign)
		case seen[p.Campaign]:
			return nil, fmt.Errorf("%s has more than one proposal", p.Campaign)
		case p.Budget <= 0:
			return nil, fmt.Errorf("%s: daily_budget must be above zero", p.Campaign)
		case p.Budget == current:
			return nil, fmt.Errorf("%s: the proposed budget is the same as the current one", p.Campaign)
		case p.Reason == "" || p.Expected == "":
			return nil, fmt.Errorf(`%s: "reason" and "expected" are both needed`, p.Campaign)
		}
		seen[p.Campaign] = true
		p.Current = current
	}
	return *answer.Proposals, nil
}
