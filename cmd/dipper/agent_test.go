package main

import (
	"strings"
	"testing"
)

func TestEachAgentGetsItsOwnTools(t *testing.T) {
	dir := workspace(t)
	allowAgents(t, dir, `{"reader": {"tools": ["read stock"], "max_run_usd": 1}, "proposer": {"tools": ["run"], "max_run_usd": 0.5}}`)
	_, url := practiceStore(t)
	serve(t, dir, url)
	as := func(name string) {
		writeConfig(t, dir, `{"version": 1, "store": {"socket": "../agents/`+name+`/dipper.sock"}}`)
	}

	as("reader")
	dipper(t, dir, "inspect", "agent").succeeds(t, "{\n  \"name\": \"reader\",\n  \"tools\": [\n    \"read stock\"\n  ],\n  \"max_run_usd\": 1\n}\n")
	dipper(t, dir, "run", "hide", "--preview").succeeds(t, "Coral Tee")
	dipper(t, dir, "run", "hide").fails(t, 1, `agent "reader" is not allowed to use "run"`, "agents.json")
	dipper(t, dir, "inspect", "store").fails(t, 1, "not allowed")

	as("proposer")
	id := propose(t, dir)
	dipper(t, dir, "read", "stock").fails(t, 1, `agent "proposer" is not allowed to use "read stock"`)
	dipper(t, dir, "show", id).fails(t, 1, "not allowed")
	dipper(t, dir, "show", id, "--records", ownerFolder).succeeds(t, "by proposer (")

	// The person can do everything an agent can.
	writeConfig(t, dir, `{"version": 1, "store": {"socket": "`+ownerFolder+`/owner.sock"}}`)
	dipper(t, dir, "read", "stock").succeeds(t, "complete")
	if again := propose(t, dir); again != id {
		t.Errorf("want the proposal that is still waiting, %s, got %s", id, again)
	}
	dipper(t, dir, "approve", id, "--records", ownerFolder).succeeds(t, "approved")
	mine := propose(t, dir)
	dipper(t, dir, "show", mine).succeeds(t, "only this account can open")
}

func TestToolChangesApplyAtOnce(t *testing.T) {
	dir, _ := connected(t)
	propose(t, dir)
	allowAgents(t, dir, strings.Replace(agentsList, `"run", `, "", 1))
	dipper(t, dir, "run", "hide").fails(t, 1, "not allowed")
	dipper(t, dir, "read", "stock").succeeds(t, "complete")
	allowAgents(t, dir, `{}`)
	dipper(t, dir, "read", "stock").fails(t, 1, `removed agent "stock-bot"`)
	allowAgents(t, dir, `{"stock-bot": {"tools": [`)
	dipper(t, dir, "read", "stock").fails(t, 1, "agents.json must be")
}

func TestServeChecksTheAgentsList(t *testing.T) {
	dir := workspace(t)
	_, url := practiceStore(t)
	for content, want := range map[string]string{
		`[]`: "must be a JSON object",
		`{"a": {"tools": [], "max_run_usd": 1, "admin": true}}`: "must be a JSON object",
		`{"../a": {"tools": [], "max_run_usd": 1}}`:             "not an agent name",
		`{"a": {"tools": ["approve"], "max_run_usd": 1}}`:       `unknown tool "approve"`,
		`{"a": {"tools": ["run"]}}`:                             `needs a "max_run_usd"`,
		`{}`:                                                    "list them in",
	} {
		allowAgents(t, dir, content)
		serveOnce(t, dir, "practice-token", serveArgs(url)...).fails(t, 1, want)
	}
	allowAgents(t, dir, agentsList)
	args := serveArgs(url)
	serveOnce(t, dir, "practice-token", args[:len(args)-2]...).fails(t, 1, "--agents")
}
