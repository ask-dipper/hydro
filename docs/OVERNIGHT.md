# Autonomous overnight development

Give the agent a mission, not a task list. Judge the run by what someone else can actually do in the morning. A single reliable workflow is worth more than several impressive-looking subsystems that don't work together.

This is a playbook, not a scheduled job or a standing instruction to start one. [ROADMAP.md](../ROADMAP.md) sets the order of work and defines done. [AGENTS.md](../AGENTS.md) sets the boundaries for changes and local access.

## Example kickoff

> **Build Dipper.** Work autonomously until 08:00 local time tomorrow. Start with Now on the roadmap and progress as far as possible through the headless product. Don't stop at the end of a milestone.
>
> Prioritize working, verified software over breadth. Make routine implementation decisions independently. You have radical trust within the permissions we've established. Use parallel agents, real integrations, credentials, browser automation and existing tooling where appropriate.
>
> Keep changes focused. Commit and push regularly to the working branch, review your work and verify it against the specs. Update the roadmap as you go.
>
> No UI development, production mutations, irreversible actions or weakened tests. Don't present simulated results as real integrations.
>
> If blocked, resolve it independently or move to the next useful piece of work. Don't wait for me. Leave a working product and a morning report with instructions to try it.

## What good looks like

The stretch goal is a headless journey like the following. These are illustrative commands and expected capabilities, not a claim that the CLI exists yet.

```sh
dipper status
dipper chat
```

Status shows whether the server, database, execution engine, workspace and warehouse connection are ready. In chat, ask:

> What were our sales yesterday? How does that compare to the previous week?

The agent queries an authorized business source, explains the comparison and identifies the source and reporting periods. Then ask:

> Save that analysis and run it every morning at 8am. Let me know if sales drop more than 20%.

The agent produces reusable workspace definitions, validates them and schedules the routine in a disposable test workspace. Exercise the threshold with controlled data and a test notification destination. Never leave live automation running on a business account.

```sh
dipper routine list
dipper run list
dipper audit list
```

Inspect what was created, what ran and under whose authority. Connect an external MCP client and demonstrate the same capability through the same operations. Keep business-specific fixtures and actual customer results out of this repository. Real source access does not authorize sending customer data to a model provider.

### Morning scorecard

Report the highest level demonstrated end to end. Each passing level builds on the one below. These are outcomes, not a deadline guarantee or a substitute for the roadmap's acceptance criteria.

| Grade | Demonstrated capability |
|---|---|
| A+ | Conversational analysis of authorized real data, reusable definitions, scheduled execution, MCP and an audit trail tying the journey together. |
| A | Working kernel, durable execution, agent and MCP with verified Snowflake connectivity and real data queries. |
| B | Working kernel, CLI, permissions, approvals, durable workflows, agent and MCP. |
| C | Complete kernel milestone with demonstrated crash recovery and automated regression tests. |
| D | Partial kernel without a complete working journey. |
| F | Scaffolding, docs or code volume without working behavior. |

A verified C beats an apparent A+ that relies on mocks, skipped checks or manual database edits. Report real and simulated boundaries separately.

## Operating priorities

1. **Correctness.** Protect authority, data and outside effects. Check what actually happened at the receiver.
2. **Working software.** Finish a usable path before opening another subsystem.
3. **Engineering quality.** Leave maintainable code and tests that catch realistic regressions.
4. **Autonomy.** Resolve routine issues without waiting. Record consequential decisions and move past blockers safely.
5. **Breadth.** Advance as far as evidence permits. Don't trade any of the above for more features.

## Before starting

- Confirm the exact stop date, time and time zone. Reserve time for final checks and handoff. Verify the machine can stay awake and the Pi session can actually continue. A single model turn is not an overnight execution mechanism.
- Verify how work resumes after context compaction, a completed turn or a transient failure. If continuous execution cannot be established, say so up front. Do not promise unattended progress based on an open terminal alone.
- Inspect the branch, remote, working tree and active sessions. Identify pre-existing changes and keep them separate. Check local grants before live tests, and verify only the access needed. Never copy secrets into prompts, logs, reports, commits or worktrees.
- Start from the current roadmap and run a baseline check. Keep a short checkpoint with the deadline, branch and commit, active criterion, last verified command, blockers and next action. Refresh it at each handoff so the next turn can resume without guessing.

## Work loop

One agent owns architecture, the shared interfaces and integration. Delegate only independent work with explicit scope and acceptance criteria. Useful parallel tasks include a regression test against an agreed contract or an isolated infrastructure adapter. Use separate worktrees under `.worktrees/` when needed. Do not let multiple agents invent incompatible kernels. The integration owner reviews and verifies the combined result.

1. Read the relevant spec and pick the next observable outcome from Now.
2. Implement one focused change with tests. Keep all product behavior accessible headlessly.
3. Run `pnpm check` and exercise the actual entry point with the [verify skill](../.agents/skills/verify/SKILL.md). Follow the [testing strategy](TESTING.md), including focused mutations or sabotage tests for critical decisions.
4. Use [local review](../.agents/skills/code-review/SKILL.md), fix confirmed problems and rerun the affected checks. Never weaken a check to claim progress.
5. Update roadmap evidence and any changed spec with the implementation. Commit focused, verified changes and push regularly when authorized. Respect branch protections and report remote CI separately from local results.
6. Refresh the checkpoint. When Now passes, follow the [roadmap handoff rules](../ROADMAP.md#keeping-this-current) and continue until the stop time.

**When blocked:** retry transient failures within a bounded budget. Inspect durable state before retrying anything that may have had an outside effect. If a decision needs broader authorization, record the trade-off and proceed with independent work. Do not silently change acceptance criteria, invent infrastructure, make production changes or bypass a required human decision. Browser automation for an authorized login is not UI development.

## Morning handoff

Before the deadline, stop starting new work, collect results from helpers, stop temporary automation and leave the workspace in a known state. Write `MORNING.md` at the repository root. Make it readable in five minutes. Use this outline:

- **Start here:** exact, tested commands from a clean terminal, prerequisites, expected results and how to stop the demo.
- **Result:** scorecard level, what works and the first limitation someone will encounter.
- **Evidence:** commands and results, crash tests, mutation results and real integrations. Name simulated, skipped, failed and unverified parts explicitly.
- **Performance:** measured startup time, memory and latency where available, with workload and environment. Mark unmeasured claims as such.
- **Decisions:** significant implementation choices, trade-offs and departures from specs.
- **Delivery:** branch, commit IDs, push and CI status, uncommitted work and any resources still running.
- **Next:** blockers, any decisions requiring the owner, the updated roadmap and the first useful command for continuing.

The handoff is a report of actual work, not a plan written in the past tense. The goal is to spend the morning using Dipper.
