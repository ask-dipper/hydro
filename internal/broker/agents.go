package broker

import (
	"encoding/json/v2"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// AgentsFile lists what each agent may do. It is in the owner's folder, so
// agents can't edit it.
const AgentsFile = "agents.json"

// Agent is what the owner allows one agent.
type Agent struct {
	Name  string   `json:"name"`
	Tools []string `json:"tools"`
	// MaxRunUSD is what one run may spend on a model. Dipper doesn't call models,
	// so the program running the agent has to enforce it.
	MaxRunUSD float64 `json:"max_run_usd"`
}

// The tools an owner can allow are the commands an agent can run.
const (
	toolInspect = "inspect store"
	toolRead    = "read stock"
	toolSales   = "read sales"
	toolRun     = "run"
	toolShow    = "show"
)

var tools = []string{toolInspect, toolRead, toolSales, toolRun, toolShow}

// The name becomes a folder.
var agentName = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]*$`)

// AgentSocket is where an agent's connection is. Each has a folder of its own,
// so that an agent can be given that and nothing else.
func AgentSocket(folder, name string) string { return filepath.Join(folder, name, "dipper.sock") }

// Agents returns every agent by name. No file means no agents.
func (r *Records) Agents() ([]Agent, error) {
	raw, err := r.root.ReadFile(AgentsFile)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var listed map[string]struct {
		Tools     []string `json:"tools"`
		MaxRunUSD float64  `json:"max_run_usd"`
	}
	if err := json.Unmarshal(raw, &listed, json.RejectUnknownMembers(true)); err != nil {
		return nil, fmt.Errorf("%s must be a JSON object that gives each agent's name its \"tools\" and \"max_run_usd\", and nothing else", AgentsFile)
	}
	var all []Agent
	for _, name := range slices.Sorted(maps.Keys(listed)) {
		a := listed[name]
		if !agentName.MatchString(name) {
			return nil, fmt.Errorf("%s: %q is not an agent name; use lower-case letters, digits, - and _", AgentsFile, name)
		}
		for _, tool := range a.Tools {
			if !slices.Contains(tools, tool) {
				return nil, fmt.Errorf("%s: %s has an unknown tool %q; the tools are %s", AgentsFile, name, tool, strings.Join(tools, ", "))
			}
		}
		if a.MaxRunUSD <= 0 {
			return nil, fmt.Errorf("%s: %s needs a \"max_run_usd\" above 0", AgentsFile, name)
		}
		all = append(all, Agent{name, a.Tools, a.MaxRunUSD})
	}
	return all, nil
}

// agent reads the list again for every request, so a change applies at once.
func (r *Records) agent(name string) (Agent, error) {
	all, err := r.Agents()
	if err != nil {
		return Agent{}, err
	}
	for _, a := range all {
		if a.Name == name {
			return a, nil
		}
	}
	return Agent{}, fmt.Errorf("the owner has removed agent %q", name)
}

func (r *Records) allow(name, tool string) error {
	a, err := r.agent(name)
	if err != nil {
		return err
	}
	if !slices.Contains(a.Tools, tool) {
		return fmt.Errorf("agent %q is not allowed to use %q; its owner can add it to %s", name, tool, AgentsFile)
	}
	return nil
}
