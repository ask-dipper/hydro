# Dipper

Dipper is a planned CLI for running repeatable business jobs. The owner defines a job in plain files. A person or an agent can propose a change, but code enforces the owner's limits and records the outcome.

**Starting point:** a Go module and a roadmap. There is no CLI yet. The first goal is a read-only preview that explains which sold-out product to hide and why.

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
just setup   # enable the secret check once per clone
just check   # lint, run tests and scan for secrets
```

The current tests validate the roadmap, not product functionality. See [AGENTS.md](AGENTS.md) for working rules.

[Apache 2.0](LICENSE)
