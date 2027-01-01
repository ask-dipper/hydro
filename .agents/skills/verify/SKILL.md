---
name: verify
description: Verify a Dipper behavior change through the actual entry point before shipping. Exercise failure paths and report observed effects. Not needed for documentation or tests alone.
---

# Verify a change

Work from the repository root. Read AGENTS.md, the changed behavior's spec and the relevant acceptance scenario. Start with the diff, including staged and new files. Don't test unrelated work.

1. State the expected user-visible result and one way the change could silently be wrong. Identify an independent observation: persisted state, a second user's view or a fake receiver's count, not just a success message.
2. Use a disposable workspace, synthetic data and local test services. Find the actual launch command in the package or README. Build if required. For real integration tests, first check the local authorization described in AGENTS.md. Stay within that grant, use the least access necessary and redact evidence. Never reset a shared database or perform live business actions.
3. Exercise the real entry point. Prove product workflows headlessly before testing any UI. For CLI work, inspect output, exit status and stored effects. For UI work, open the page, exercise the interaction and inspect the rendered result and errors. For tooling, run the actual command against a valid fixture and a deliberately invalid one.
4. Try the most relevant failure: invalid input, denied actor, double submit, stale approval, lost reply or process restart. Check what **didn't** happen as well as what did. For outside actions, count accepted effects and check the audit record. Use docs/architecture/core-tests.md and pressure-test-follow-up.md to choose cases.
5. Turn a reproduced regression into a focused test when in scope. Follow docs/TESTING.md. For changed safety logic, run `pnpm mutate --mutate path/to/file.ts` or a targeted sabotage test and explain meaningful survivors. Run `pnpm check` at the root and `git diff --check`. Clean up only resources you created.
6. Report commands, expected versus actual observations, failures and anything not exercised. If the product cannot start, give the blocker. Passing tooling checks or a prototype demo does not verify the platform.

For changes to the refund prototype itself, follow prototypes/refund/README.md in its separate workspace. Confirm the local database is disposable before running the demo or tests.
