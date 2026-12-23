# Dipper

Dipper is a planned CLI for running repeatable business jobs. The owner defines a job in plain files. A person or an agent can propose a change, but code enforces the owner's limits and records the outcome.

**Current state:** the CLI can create and check a workspace. It cannot connect to a store or run a job yet. The first goal is a read-only preview that explains which sold-out product to hide and why.

## Try it

Install Go, [just](https://just.systems) and [direnv](https://direnv.net), including direnv's shell hook. Then, from the repository root:

```sh
just setup      # once per clone
dipper --help
```

`dipper` works anywhere inside the repository and rebuilds itself when the code changes. Without direnv, run `scripts/bin/dipper` instead.

Create a workspace in a directory of its own:

```sh
mkdir -p playground/shop && cd playground/shop
dipper init       # write dipper.json, or leave an existing one unchanged
dipper validate   # name any invalid field
```

`dipper.json` holds only a format version for now. Never put credentials in it. Commands exit 0 on success, 1 on failure and 2 for a mistake in the command line.

## Roadmap

Open [docs/map/index.html](docs/map/index.html) locally in a browser. No server is required. On GitHub, clone the repository first.

| Tab | Purpose |
| --- | --- |
| Principles | The rules every design must follow. |
| Map | The capabilities a job may need, not a prescribed architecture. |
| Progress | The order of jobs and the evidence needed to finish each one. |
| Build guide | The engineering sequence for Job 1: Useful, Actionable, Trustworthy. |

## Develop

Install Go (see [go.mod](go.mod)) and [just](https://just.systems). From the repository root:

```sh
just setup   # once per clone: enable the secret check and the dipper command
just check   # lint, run tests and scan for secrets
```

The tests run the built CLI in temporary directories and validate the roadmap. See [AGENTS.md](AGENTS.md) for working rules.

[Apache 2.0](LICENSE)
