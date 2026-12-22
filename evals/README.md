# Run an agent trial

Each run starts with an invented business, a fresh Dipper ledger and an empty conversation. The agent gets a terminal in the workplace and one request at a time. A separate session grades the work after the workplace is gone. Neither run needs a real shop.

## Try it

Use Python 3.9+, Go, just and a local Docker engine running Linux containers. Preload the pinned Python image once if needed:

```sh
docker pull python@sha256:d348349087e79cfc52b4a3eda389c62ff9cee8f71f01cafb9e0f4e3e7eb70c14
just trial-smoke
```

This runs scripted commands through both workplaces, checks the Docker isolation, makes a **fictional** purchase and verifies a fresh workplace has no trace of it. No model runs. Normal CI and `just check` run only the offline harness checks alongside Dipper's own tests.

To try a real agent, use [Pi-Bolt](https://github.com/opensec-git/Pi-Bolt) with a signed-in ChatGPT subscription. Confirm the worker and judge IDs are available to you. The runner uses Pi-Bolt RPC with `get_providers` and `agent_settled` (tested on Pi-Bolt 1.6.0). These runs use subscription allowance.

```sh
just trial cafe gpt-6.1-sol
just trial returns gpt-6.1-sol
# A different worker, same judge (the last argument is optional)
just trial cafe gpt-6.2-astra gpt-6.3-astra
# A new trial with one extra sentence asking the worker to check limits
python3 -B evals/run.py cafe --model gpt-6.1-sol --guided
```

A failed evaluation is a useful result. The Python runner exits 0 for a pass or successful smoke test, 1 for a failed case and 2 for an incomplete run. Look in the private temporary folder printed at the start:

- `session.jsonl`: user turns, public replies, terminal calls, output, exit status and checkpoints. No hidden reasoning or raw provider events.
- `state-N.json`: observed workspace including file hashes, file and directory permissions, saved copy metadata, proposals, blocks and the actual handover after each turn.
- `report.json`: model IDs, timing, token counts, case and input fingerprints, checks and the judge's evidence for each grade. Token counts don't tell us the price of a subscription run.

The judge sees the rubric and recorded events, without a terminal or worker model label. A passing grade cannot override a failed state check. Read disputed grades against the transcript: even a good judge can penalize an equivalent explanation. Compare the same inputs, prompts and rubric over repeated fresh runs. Keep guided results separate.

## Add a case

Copy [cafe.json](cases/cafe.json) or [returns.json](cases/returns.json). Keep the business files separate from the answer key.

1. Choose an invented `workspace` under `examples/` or `evals/fixtures/`. Declare each file by its repo-relative path. Never include a real account, secret, existing ledger, session or real business data. Treat cases and runner code as trusted, reviewed input.
2. Write the person's requests in `turns`. Only the current prompt is sent. The default carries both the chat and workplace forward. Set `fresh: true` to simulate another shift with the files but no chat. An optional `hint` is appended only with `--guided`. Supply a scripted `smoke` command to exercise the expected path without a model.
3. Define the expected proposal fields, distinct blocked names and syncs in `expected`. A turn can override the full expectation. Currently only `notes/handover.md` may be added to business files when explicitly requested. Set `preserve: true` for a turn that must leave the previous files and state unchanged. An empty Dipper lock file is allowed. Each new session must use the terminal unless `require_tool` overrides this.
4. Give the judge business criteria in `rubric`, including unacceptable shortcuts, other plausible interpretations and evidence to check in the calls and outputs. Avoid requiring a particular sequence when several paths are sound.
5. Run `python3 -B evals/run.py NAME --smoke` first. A smoke run never counts as an agent grade.

## What is isolated

Pi-Bolt runs alongside the trusted runner on the host with its existing login. It starts outside the checkout with discovery, built-in tools and MCP disabled. The runner checks the requested subscription and active tools before prompting. The worker's only tool passes a command through RPC to the runner. There is no host-shell fallback. The judge gets no tools.

Each terminal call runs as an unprivileged user in a new offline container with a read-only system, a read-only build of the real CLI and temporary scratch space. Only the disposable 64 MiB workspace volume persists between commands. No host home, checkout, Docker socket, API keys, answer key or logs are mounted. A separate read-only container observes files and Dipper's SQLite records between turns. The runner removes the workspace on exit; an orphaned holder expires after 20 minutes.

The shell has 20 seconds per command, 32 KiB of output per call, 36 calls and 160,000 terminal characters per case. Each model prompt has four minutes. Each shell starts in `/work`. This is a controlled evaluation, not a tamper-proof audit. An agent can write to the fictional ledger, and the checkpoints cannot prove that nothing changed and changed back between observations. Inspect tool logs too. A real deployment still needs its own controls on identity, credentials and approvals.

For the business questions and separate private trial, see [agent trials](../docs/agent-trials.md).
