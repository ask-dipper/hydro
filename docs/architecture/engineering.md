---
spec: engineering
status: draft
verified: 2026-12-30
summary: "How we keep code correct, checks fast, memory low and the platform ready for 250 people."
---

# Engineering

How we keep code correct, checks fast, memory low and the platform ready for 250 people. The [tool stack](tool-stack.md) covers what the platform is built on.

**The checks and reviews here are for the platform's own code.** A business working in its [workspace](../concepts/kernel/workspace.md#separate-from-the-platform) never meets them. Its changes go through validation, policies and approvals inside the platform.

`pnpm install` sets up the local tools and commit hook. `pnpm check` runs formatting, lint, types, package boundaries, docs and tooling tests. The same command is configured for GitHub Actions. Platform integration tests use fresh, disposable Postgres 18 databases. Run a local Docker daemon and pull `postgres:18.7` before the first check. The [test helper](../../test/support/postgres.ts) binds a random loopback port, never uses a configured database and discards its container on exit. Nightly suites and [release channels](releases.md) are planned. Numbers marked "target" are guesses to test. The rest were [measured](#measurements).

## Principles

**[Borrow mature infrastructure. Build the distinctive product.](README.md#build-or-borrow)**

1. **Use the strongest option that fits.** Make a mistake impossible, or else make the build fail, or else test for it.
2. **A check blocks or it is off.** There are no warnings, because people and agents learn to ignore them.
3. **Every check has a time budget.** Going over fails the build, so slowness gets fixed early.
4. **Checks give the same answer every time.** AI review can comment and never blocks a merge.
5. **The same checks run everywhere.** `pnpm check` runs on a laptop what CI runs on a pull request.

Bulk ELT ingestion, dbt Core transformations, and Cube semantic/BI metrics live in [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md), not in Hydro.

## Correct code

| Tool | Do | Don't |
|---|---|---|
| TypeScript 7 | Use the strictest settings. Check all outside data when it arrives, including database rows | Use `any`, or silence an error without a written reason |
| pnpm workspace | Make each module its own package | Add a separate import-rule tool yet |
| Oxlint | Turn on [chosen rules](#lint-rules) one at a time | Turn on whole categories |
| Oxfmt | Format everything. Pin the exact version, because it is not yet 1.0 | Discuss style |
| Postgres | Enforce key promises with constraints | Rely on application code alone |
| Ruff | Lint and format Python | Add a second Python linter |

### Package boundaries

The kernel, work, data, BI, app and agent modules are separate packages. In a trial, TypeScript refused an import of a package that was not declared as a dependency.

- Each package sets `rootDir` to its own source. Without it, a relative path such as `../../kernel/src` gets around the boundary.
- Only the data package may depend on `snowflake-sdk`, and only one internal package on DBOS. A small script checks this, because any package could add the dependency.

### Lint rules

| Catches | Rules |
|---|---|
| Forgotten or misused promises | `no-floating-promises`, `no-misused-promises`, `await-thenable`, `return-await` |
| A new status that some code does not handle | `switch-exhaustiveness-check` |
| Unchecked data | `no-unsafe-assignment`, `no-unsafe-argument`, `no-unsafe-return`, `no-unsafe-type-assertion` |
| Throwing something that is not an error | `only-throw-error` |
| Hidden type errors | `no-explicit-any`, `no-non-null-assertion`, `ban-ts-comment` |
| Tangled or dead code | `import/no-cycle`, `no-unused-vars`, `no-empty` |

- Allow unawaited calls to `node:test`, whose `test()` returns a promise nobody needs.
- An exception is made on one line, with a reason. Unused exceptions fail.
- A new rule needs an example of a real bug it would have caught.

### Tests every operation must pass

[Operations](../concepts/kernel/operation.md) are declared in one place, so one set of tests runs against all of them. Each operation must refuse a caller without access, write its audit event, and work from the CLI. A new operation is covered without anyone writing a test.

Use the [testing strategy](../TESTING.md) to choose unit, integration and headless end-to-end scenarios. Inspect branch coverage and run focused StrykerJS mutations on demand. Neither percentage is a CI gate.

## Fast checks

| When | What runs | Target |
|---|---|---|
| On commit | Format and lint changed files | 2 seconds |
| Pull request | Types, lint, format, package boundaries, docs, operation tests, [core tests](core-tests.md) | 2 minutes |
| After merge | Tests against real Snowflake, Cube and sandboxes | 10 minutes |
| Nightly | Sabotage checks, load test, memory test, core tests on Bun | None |

| Tool | Do | Don't |
|---|---|---|
| GitHub Actions | Use one workflow. Cancel runs for outdated commits | Put logic in the workflow that cannot run on a laptop |
| Node's test runner | Run test files in parallel, each with its own database | Mock Postgres or DBOS |
| Playwright | Cover a few key journeys | Test every screen this way |
| Lefthook | Format and lint on commit | Run tests on commit |

- `scripts/check.ts` runs the checks in parallel. The initial budgets are 5 seconds each for docs and package boundaries, 10 for formatting, 20 each for lint and types, and 100 for tests. The 120-second total covers `pnpm check`, not runner startup or dependency installation.
- Pull requests never call Snowflake or an AI provider. Both are slow, vary between runs and cost money.
- A failure after merge blocks [release of that build](releases.md#checks).
- A flaky test is fixed or removed within a day. It is never retried until it passes.
- [Node's runner](../../scripts/test.ts) runs up to 15 files in parallel, each in a fresh process. Keep crash tests in several files. Run a single file with `node --test test/crash.test.ts`. The runner discovers all tests even if they're missing from the timing hints. Refresh the order from measured file durations when the last slow file keeps other workers idle. A missing summary, interruption or test failure fails the check.

On a 12-core Mac, 444 scenarios took 93.7 seconds at 15 workers and 93.6 at 17. With 520 scenarios across 89 files, alphabetical order reached the 100-second deadline. Starting longer files first took 96.6 seconds on Node 26.15.1 with warm images. Also caching the test processes' compiled modules took 96.7 seconds, so we didn't keep that change. With 528 scenarios in the same 89 files, the Postgres tests often started near the end. Refreshing the order cut the median from 97.94 seconds (97.87–98.00) to 96.44 (96.42–96.46). Two instrumented runs each with 15 workers after fixing a test that raced an earlier wake. These are local observations. CI timing is unmeasured.
- **Sabotage checks** break one safety rule on purpose and expect a test to fail. They cover only code that guards actions, access and secrets.

On that Mac, 15 idle restarts, each after a CLI `whoami`, took 87 ms median (23–156) to exit after SIGTERM. Interrupting the three idle polling timers cut that to 5 ms (4–6) on the same workload. This measures local shutdown with a test receiver and no outside request, not the time to drain active operations.

### Local review

Use the repository's `code-review` skill for an advisory review of the actual diff. For changes to core or operation tests, lint, types, time budgets, migrations or CI, check especially for lost coverage, weakened enforcement and recovery failures. Show evidence rather than treating an agent's verdict as approval.

Review runs locally, not as a required AI check. Respect repository protections and the separate [release requirements](releases.md#checks).

## Memory

The server coordinates. Sandboxes, Cube and Snowflake do the heavy work.

| Tool | Do | Don't |
|---|---|---|
| Container limits | Cap the server at 1 GB (target), and cap every sandbox, Cube and Postgres | Raise a limit before finding the cause |
| Streams and pages | Send large results to files, and read them a page at a time | Load a whole result into the server |
| OpenTelemetry | Track memory, queue length and slow operations | Record inputs, results or customer data |

- Every queue, cache, query and upload has a size limit.
- The nightly memory test runs the server under its real limit for hours. A leak shows up as a failure.

## 250 people

We assume 25 to 50 of 250 people are active at once (target). One server and Postgres should be enough, and only a load test can confirm it.

| Tool | Do | Don't |
|---|---|---|
| Our own load script | Simulate a workday: apps, agents, approvals, routines and a backfill, all at once | Test only simple page requests |
| Postgres and DBOS queues | Enforce [execution priority](../concepts/work/run.md#execution-priority) per resource. Measure interactive wait times and verify that background and bulk jobs progress under sustained load | Add Redis or Kubernetes before measurements justify them |
| Snowflake | Give apps, agents and pipelines separate compute, with timeouts and spending limits | Share compute between them |
| Sandbox service | Run it on its own machine, with a queue. Ten sandboxes at 1 GB need 10 GB | Let sandboxes compete with the server for memory |
| Standby server | Wait on the same Postgres lock as the active server | Run two active servers yet |

### When a server dies

Start with one active server. Restart the process automatically on the same host. Before resuming dispatch, reacquire the Postgres lock and check the [recovery state](../concepts/kernel/workspace.md#restoring-a-backup). A server that loses ownership must stop dispatching. Test process crashes, network loss and replacement while the old server is still alive.

If the host fails, an administrator provisions a replacement and reconnects surviving storage or follows [backup recovery](backups.md). Measure that downtime separately from process restart. There is no five-minute host replacement promise.

Defer automatic standby failover until a deployment requires it. For that profile, target under five minutes and test real power and network loss, database failure detection and exclusive ownership before advertising it.

## Node and Bun

The server, tests and package installs use Node 26 and pnpm. All 30 refund tests also passed on Bun 1.5.

- Bun used 40 to 110 MB less memory and was no faster. One sandbox can use more than it saves.
- DBOS and Snowflake name Node as their requirement. We have not tried `snowflake-sdk`, `pi-ai` or the MCP SDK on Bun.
- Shared code uses no Bun-only features, and core tests run on Bun nightly without blocking anything.
- Bun can package a program as one file, which may suit the CLI. Compare it with Node when we build the CLI.

Reconsider if DBOS and Snowflake support Bun officially, or if server memory becomes a problem.

## Reading a workspace

Load definitions by their full object IDs in one `git cat-file --batch` call after selecting a commit. Match the object ID, type, byte length and delimiters of each reply. Never substitute a checkout file for a missing blob. Allow at most 256 files, 256 KiB per file and 1 MiB of definitions, plus bounded header space.

On the same 12-core Mac, starting [a test workspace](../../test/support/flow.ts) from a committed checkout through two CLI sign-ins took 1,153 ms median (1,143–1,253) with separate `install` and server processes. [First start](deployment.md#first-start-from-an-existing-workspace) took 915 ms (907–928). Nine runs each on Node 26.15.1 after a warm-up. Each includes a new Postgres database, a new Git repository with seven definitions and four new passwords, on the same running test container. The first run including the container start took 1,888 and 1,542 ms respectively. Single-user host, no AI or warehouse. The standalone installer remains in the recovery, preview, dispatch and upgrade checks.

On an Apple M6 with Node 26.15.1 and Git 2.98.0, 11 warm loads of the same temporary repository using `load` in [version.ts](../../packages/server/src/version.ts) took 16.7 ms median (16.2–18.9) for 16 small definitions and 21.4 ms (20.5–23.8) for 96. At `d7e2fcb`, one Git process per file took 74.7 ms (73.0–77.9) and 384.7 ms (378.7–388.9) respectively. The fixture used the test workspace plus connections. This measures reading and validation, not checkout, installation or CI time.

## Measurements

Taken on December 30, 2026 with the refund prototype, on an Apple M6 with 12 cores and 16 GB. The code is small, so expect these to grow.

| What | Result |
|---|---|
| Type check | 0.06 seconds |
| Oxlint with type information | 1 second |
| Oxfmt, import check, unused code check | Under 0.5 seconds each |
| 30 crash tests, one at a time | 66 seconds |
| The same tests, 4 at once | 18 seconds |
| The same tests, 8 at once | 11 seconds |
| Sabotaging ten rules, one at a time | About 20 minutes |

| Server | Node 26 | Bun 1.5 |
|---|---|---|
| Memory, idle | 85 MB | 44 MB |
| Memory, 5,000 refunds waiting | 150–210 MB | 143 MB |
| Memory after restarting with those 5,000 | 285–314 MB | 179–218 MB |
| Queue all 5,000 | 10 seconds | 10 seconds |
| One small refund with 5,000 waiting | 84–140 ms | 85–113 ms |

Oxlint's `correctness` and `suspicious` categories gave 46 findings, and at least 14 were only how `node:test` works. The chosen rules gave 56, with none of those. Most were database rows used without checking their type, which is worth fixing in real code.

Taken on December 31, 2026 with the platform's own tests, on a 12-core Mac that was also running other work. Compares one Postgres container per test with one per test file, where every test still gets its own database and login.

| What | Container per test | Container per file |
|---|---|---|
| Open an empty database, after the first | 1.1 seconds | 0.04 seconds |
| Close it | 0.2 seconds | 0.04 seconds |
| 116 tests, files in parallel (median of 3) | 68 seconds | 58 seconds |
| 47 recovery, routine and identity tests, one file at a time (mean of 2) | 167 seconds | 134 seconds |

GitHub's standard Linux machine for private repositories has 2 cores. The two-minute target has to be measured there.

## Decided

| Question | Answer |
|---|---|
| AI review | Local and advisory |
| Coverage targets | None |
| Repository | Private for now, public later under MIT |
| Initial server recovery | Automatic process restart, manual host replacement |
| Runtime | Node 26 |

## Order of work

1. Correct code and fast checks, before any kernel code.
2. The operation tests and load script, alongside the first operations.
3. Memory limits and the nightly tests, once there is a server to measure.
4. Verify process restart, single-writer recovery and backup restoration before a company relies on the platform.

## Open questions

- If 2 cores cannot meet two minutes, do we pay for larger machines, use our own, or move some crash tests to after merge?
- Who pays for the shared Snowflake account that tests use, and what is its spending limit?
- Do we require a Postgres that switches over by itself, or only recommend it?

## Sources

- Oxlint: [type-aware linting](https://oxc.rs/docs/guide/usage/linter/type-aware)
- GitHub: [approving pull requests](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/approving-a-pull-request-with-required-reviews), [protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches), [runner sizes](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)
- Postgres: [connection settings](https://www.postgresql.org/docs/current/runtime-config-connection.html)
- Bun: [Node compatibility](https://bun.com/docs/runtime/nodejs-compat)
