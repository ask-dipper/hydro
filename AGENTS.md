# Working on Dipper

Read the [README](README.md) first. Its "Key principles" apply to every change.

This repo is public. Never commit customer data, credentials or internal discussion. Use made-up data in tests and examples. If gitleaks blocks a commit, remove the secret. Never skip the hook.

## Commands

- `just setup` turns on the pre-commit secret check. Run it once per clone.
- `just check` runs what CI runs on your code. It must pass before you call work done.
- `just fmt` formats. Don't format by hand.
- `just snapshot` builds the release archives locally. Run it after changing `.goreleaser.yaml`.

## Keep the core general

Dipper must not know what business it's in. Names like "invoice" or "campaign" belong in workspace files, never in the general core. Service-specific vocabulary is allowed in the corresponding connector. `just lint` checks for the obvious words, but the real test is the design:

- Every feature has to work for all three businesses in `examples/`, which should only need changes to their own files.
- Code for talking to one outside system stays in its own package, away from limits, approvals and records.
- If you're about to take a shortcut that makes the core less general, stop and ask first.

## Layout

- `cmd/dipper`: the entry point. Keep logic out of it, because the tests don't run it.
- `connectors/`: built-in connectors and their settings.
- `internal/`: the general engine. `internal/cli` defines the commands.
- `examples/`: three made-up businesses. Each end-to-end test gets its own copy. Don't run Dipper in here, because it changes files. Use `just play`, which makes copies in `playground/`.
- `test/e2e`: end-to-end tests.
- `evals/`: [agent trials](evals/README.md). Invented workplaces only. Keep grading criteria and transcripts outside the worker's workspace. Don't run models without permission.
- `docs/`: [specs and implementation plans](docs/README.md).

## Tests

- Prefer end-to-end tests. Add a `.txtar` script to `test/e2e/testdata` that runs `dipper` as a user would and checks its output, exit code and files. The [testscript docs](https://pkg.go.dev/github.com/rogpeppe/go-internal/testscript) list the available commands.
- Write a unit test only when a case is hard to reach through the CLI.
- There is no coverage target. Test behaviour someone would miss if it broke.

## Code

- Prefer the standard library. A new dependency needs a reason in the pull request.
- Fix lint findings. If one is wrong, use `//nolint:name // reason`.
- Results go to stdout, and errors and usage go to stderr. Failures exit non-zero.

## Changes

- Add a line under "Unreleased" in [CHANGELOG.md](CHANGELOG.md) for anything a user would notice.
- When a business can do something new, update [the product map](ROADMAP.md) in the same change. Date it, update the relevant rows in plain language and link the evidence. Distinguish examples, agent trials and proven business value. Change the end goal only when the direction changes.
- Keep one priority at the top of the map. Log the latest three milestones with dates, what became possible and what remains unproven. Keep private results out.
- Only release when asked. Follow [docs/releasing.md](docs/releasing.md).
