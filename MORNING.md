# Dipper | December 31

> **Historical report.** It describes the project before Cube, ingestion and dbt moved to Dipper. `pnpm try`, `demo:journey`, `demo:analysis` and `demo:schedule` no longer exist. Start with the [README](README.md).

## Start here

Docker must be running. Node 26, pnpm 12, Git, Zsh, dependencies and both Docker images are installed here.

```sh
cd /Users/isaaclyon/Developer/personal/dipper-two/.worktrees/headless
pnpm try --alert
```

Leave it running. Paste the printed commands, from `cd` through the last `pnpm` line, into a second terminal.

1. Maya sees web orders: **70 vs 100 USD, down 30%**. Sam also sees point of sale: **120 vs 120**. Compare the saved question with the app, then follow `query explain` to the load.
2. The service saw web orders only. At 08:00 Denver on the test clock it requested one notification. Match `routine history` to the `service/monitor` audit event and `happened` in `run show`. Only the routine and day went to a loopback receiver. The schedule is already paused.
3. Press Ctrl+C in the first terminal and wait for `Cleaned up.` Profiles are temporary. Start fresh after midnight Denver. The playground also stops after four hours.

```sh
pnpm demo:journey
pnpm demo:plans
pnpm demo:restore
```

These self-cleaning demos show a two-turn chat and alert, an approved plan, then a recovery without a duplicate payment. Synthetic data, scripted replies, no key.

For real chat, pipe a key from a secret manager to `node scripts/journey.ts --openai-stdin` (guided) or `node scripts/try.ts --openai-stdin` (your questions). OpenAI gpt-4.1-mini receives prompts, instructions and synthetic tool results and bills your key. Do not enter business data.

## Result

**A on the overnight scorecard.** Working CLI, kernel, durable workflows, agent, external MCP and live Snowflake reads. The missing step is scheduled, governed analysis of real business data. The [test loader](packages/work/src/load.ts) remains for development stores only. No live orders were imported.

With `chat --private-warehouse`, the model plans a comparison. The CLI requests the totals separately and displays them locally. Freshness is unknown. This observation cannot feed a governed schedule. The demo compares synthetic non-canceled subtotals by processing day, not net revenue.

## Evidence

- **Checks:** `pnpm test`: **529 passed, zero skipped or canceled** (97.98s). `pnpm check` passed locally in 98.6s and again on the pushed commit in 98.4s. Some earlier runs hit the 100s test deadline. Starting slower files earlier cut median time from 97.94s to 96.44s (528 tests, two runs per order). Same isolation and deadline, little margin under load.
- **Fresh export of `2bb7e98`:** Offline frozen install with scripts disabled. All 13 alert commands, nine default commands, the three demos above, first install and 16 focused tests passed with private checkout permissions. An independent reservation scenario ran twice from empty Git workspaces (12.9s, 12.2s). Different winners, one delivery each. MCP lost access on revocation.
- **Local:** All eight demos passed. `pnpm demo:analysis` kept $70 visible during a delay and preserved the $77 correction after rejection and restart. `pnpm demo:schedule` killed the server after acceptance: two attempts, one notification. Tests use doubles for the model, shops, Cube and warehouse. Four separate real Cube proofs passed 11, 14, 6 and 4 checks.
- **Shopify:** Check effective scopes with `currentAppInstallation`. Verify shop identity and `read_all_orders` separately before a historical backfill. Access to recent orders alone does not establish historical access.
- **Live data:** Verified Snowflake identity, aggregates, two-day comparison, arithmetic and traces. The comparison totals stayed out of the model, conversation and diagnostics.
- **Development:** Historical Cube/Snowflake comparison proofs moved out of Hydro to [Dipper](https://github.com/ask-dipper/dipper).
- **Recovery:** `node scripts/upgrade.ts` preserved pending approval and history. A restore queued behind another edit returned `stale`. `node scripts/restore-proof.ts` matched 64 tables and three Git refs. Live and provider history remain.
- **Faults:** Fixed inconsistent reads across state changes. Caught both missing locks, four access bypasses and two unsafe restore variants. A failed test exposed a worker resuming before the intended pause. Reproduced delivery under still-valid authority. The test now waits for that worker and asserts zero attempts before and after release. No whole-project mutation or coverage run.

## Performance

Local Mac, 12 cores, Node 26.15.1 from fnm, warm Docker images. In a pseudo-terminal, `pnpm try --alert` was ready in 3.79s. Checked all 13 printed replies. Server RSS moved from 289 to 292 MiB (excludes Docker). In 21 warm Zsh launches each, including pnpm, `status` median 74.7 ms (71.2–78.0), `query run` 87.6 ms (83.7–94.3). Ctrl+C to cleanup took 356 ms, exit 0, profiles gone. All 13 commands also passed under the default Homebrew Node (ready in 4.18s).

`node scripts/from-empty.ts` reached ready in 1.77s including container startup and finished in 3.20s. `pnpm demo` restarted in 288 ms. The live synthetic warehouse journey took 44.1s. Single observations. No production or hosted performance measurements.

## Decisions

- Postgres records intent before dispatch. DBOS resumes work. Authority is rechecked before send. Unknown outcomes require evidence. An accepted request cannot be recalled.
- Git pins the workspace. Chat and MCP can propose changes. Publishing and enabling each need fresh human proof. One active writer, disposable installs only.
- Cube sums must match visible publication rows before disclosure or delivery. That catches wrong sums, not missing orders.
- Restore creates a new version without decisions and invalidates a pending send. A remote booking system still needs its own uniqueness check.

## Delivery

`feat/headless` is clean and pushed at `2bb7e98` (84 commits since `2204189`). See `8977911` for consistent reads, `bb1560c` for the alert walkthrough and `655aaf1` for private checkouts. Pushed only this branch. No PR, merge or release. CI runs on PRs and main, not this branch push.

This report is local and untracked in the original checkout. Your roadmap, documentation and tooling edits are still there. Reconcile before merging. Run checks inside `.worktrees/headless`; the original lint picked up nested worktrees. I left 57 local helper worktrees (`.worktrees/h-*`), including uncommitted experiments, rather than force removal.

The Git pre-commit hook falls back to this worktree. Reinstall hooks before retiring it. I moved six obsolete test profiles from a helper tree into private temporary storage. Some test logs and scratch files remain.

To repeat the check with the same Node build from `.worktrees/headless`:

```sh
PATH="$HOME/.local/share/fnm/node-versions/v26.15.1/installation/bin:$PATH" pnpm check
```

The demos shut down. I found no remaining Dipper test containers or metrics networks. The development warehouse proofs removed their test schemas on successful completion. No live schedule was enabled.

**Incidents:** One helper used a machine-wide process-name kill for `durable.test.ts` and interrupted another benchmark. A second ran wildcard removal with an unset directory inside its `h-restore-proof` worktree. It restored or rebuilt 319 tracked files, dependencies and three new files. I verified paths and the recovery drill, not byte identity. Helpers wrote fixed temporary files, including `/tmp/x`, benchmark logs and a dialect scratch file. I restricted subsequent helpers. I saw no change to your original work, but cannot rule out other effects of those commands.

## Next

Try `node scripts/from-empty.ts` for initialization, installation, publication and restore. [Setup](docs/architecture/deployment.md) · [Roadmap](ROADMAP.md). Next: a development store for the test pipeline, warehouse edition check, isolated reader and automated transfer. The live store needs a separate read-only path, not broader order permissions for recent orders. Production backups, dependency isolation and load at scale are unverified. No production writes or live business actions.
