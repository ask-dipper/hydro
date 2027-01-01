# Testing Dipper

**Cover promises, not lines.** A good test fails when a realistic defect breaks a user-visible outcome. Start with the [roadmap](../ROADMAP.md) and the behavior's spec. Pick the cheapest test that can actually observe the failure.

## Where to test

Start near **60% unit, 30% integration and 10% headless end-to-end** by number of scenarios, not runtime or lines. This is a planning heuristic, not a quota or a CI gate. Durable execution and data publishing should lean more heavily on integration tests. Never split or duplicate tests to chase the ratio.

| Layer | What belongs here | Refund example |
|---|---|---|
| Unit | Pure decisions, validation, state transitions and boundary values. No network or database. | A $50 standing grant covers $50 but not $50.01, another account or a revoked grant. |
| Integration | Real module boundaries, transactions, permissions, constraints and recovery. Use real Postgres and DBOS with isolated state and a controlled external receiver. | Race two requests, restart after acceptance and count refunds at the receiver. Verify the audit trail and any unresolved outcome. |
| End-to-end | A small number of complete journeys through actual public clients and a running server. Start headless. | Support requests via CLI, finance decides from another session after a restart, support inspects the result. Repeat through MCP once available. |

Use contract tests at the integration layer for every registered operation: validate inputs, deny unauthorized callers without effects, check audit attribution and exercise the public interface. Share the contract, not a separate full journey per operation. When a UI exists, test only what rendering and interaction add.

## What counts as covered

- For a change, show the normal outcome and the most plausible failure. Assert the observable result, including absence of unintended writes, sends or disclosure. Avoid assertions about private helper calls.
- For a bug, reproduce it with a failing test first when practical. Keep the smallest regression test that distinguishes broken from fixed behavior.
- For permissions, money, credentials and irreversible effects, cover **every applicable safety rule**. Include denial, boundary inputs, changed authority, concurrent attempts and interrupted execution where relevant. Map these to [core cases](architecture/core-tests.md) and [follow-up cases](architecture/pressure-test-follow-up.md). Count effects outside the system under test.
- For code that controls safety, demonstrate that breaking the rule makes a test fail. A passing happy path or high line coverage is not enough. Record unresolved risks rather than marking a roadmap item done.
- Use deterministic fixtures for model outputs, clocks and external providers. Keep paid integrations out of PR checks. A local fake proves our behavior, not provider compatibility. Run separate authorized integration checks for that.

## Measuring the suite

Run from the repository root:

```sh
pnpm check
pnpm coverage
pnpm mutate
pnpm mutate --mutate scripts/packages.ts:29-39
```

`pnpm coverage` uses Node's test runner to report lines, branches and functions, including untouched source files. Inspect uncovered decisions in changed code first. No global percentage is a release criterion. The check orchestrator is run by `pnpm check`, not by the tests it launches.

`pnpm mutate` runs StrykerJS on the package and documentation validators and platform package sources. It changes one expression at a time in a temporary copy and runs `pnpm test`. Use `--mutate` with a file or line range for a focused run. The command runner sees the suite as one command, not individual tests. It cannot tell which test killed a mutant or distinguish an uncovered mutant from a surviving one. Compare with the coverage report.

- **Killed:** a test failed. For a critical rule, verify the intended assertion failed, not just setup.
- **Survived:** identify a real behavior change and add a test, or explain why the change is equivalent or out of scope. No unexplained survivor on a safety rule being shipped.
- **Timeout or error:** investigate separately. Do not count infrastructure failures as proof of protection.

Read `reports/mutation/mutation.html` locally or inspect `reports/mutation/mutation.json`. Reports contain source code. A successful command means the run completed, not that every mutant was caught. Don't suppress mutants or relax checks to improve a score.

Run mutations on demand, especially for changed decision logic. Keep them outside the [fast PR checks](architecture/engineering.md#fast-checks). Use disposable local fixtures only, without live credentials in the environment. The temporary copy is not a security sandbox. For faults Stryker cannot express, such as a process dying between a remote send and a database commit, keep targeted crash and sabotage scenarios. Never mutate the live checkout or a real provider.
