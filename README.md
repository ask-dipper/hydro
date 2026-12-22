# Dipper

Dipper helps people run their business. It pulls in their data, does work with it, and puts the result where it's needed.

You describe something in a file, like "suggest ad budget changes every Monday", and it becomes a command. You, a schedule or an AI can run it. If it wants to change something in the real world, Dipper checks that it's allowed, asks you if needed, does it, and writes down what happened.

> **Status:** just started. Dipper can suggest changes, block the ones over your limits and make the ones you approve, but only to files standing in for real systems. You can also [connect a simulated Shopify store](examples/README.md#connect-a-simulated-store) and [query it](examples/README.md#query-a-simulated-store), then [suggest a reorder](examples/README.md#suggest-a-reorder). There’s an [experimental read-only Shopify connection](connectors/shopify/README.md) for shop details, current inventory and sales quantities. Try the [examples](examples/README.md), [run a shared calculation](examples/README.md#run-a-shared-calculation), [keep a local copy](examples/README.md#keep-a-copy), [review past decisions](examples/README.md#look-back-at-a-decision) or [check an interrupted change](examples/README.md#check-an-interrupted-change). See the [roadmap](ROADMAP.md) for what comes next.

## Key principles

1. **Dipper is a CLI.** If the CLI can't do it, it doesn't exist.
2. **It's for the person running the business,** not only engineers and analysts.
3. **What you build is yours.** It's plain files in Git, and Dipper is open source.
4. **Code enforces the limits.** We never rely on asking an AI nicely, and AIs never hold the passwords.
5. **Dipper never guesses whether something happened.** It checks, or it asks.
6. **Every part can be swapped:** the AI, the database and the tools.

## Install

Download a build for macOS or Linux from [Releases](https://github.com/ask-dipper/dipper/releases):

- **Stable:** numbered versions, such as `v0.1.0`. None yet.
- **Nightly:** the latest `main`, rebuilt each night if anything changed. It may be broken.

## Develop

You need [Go](https://go.dev/dl/) and [just](https://just.systems). Other tools are fetched the first time you use them, so the first `just lint` is slow.

```sh
just setup   # once per clone: block commits that contain secrets
just build   # build bin/dipper
just fmt     # format
just check   # lint, test and look for secrets
```

To see whether an agent can use Dipper, try the [resettable café and returns trials](evals/README.md). These are optional and use invented records.

[AGENTS.md](AGENTS.md) has the working rules, [docs](docs/README.md) has the specs, and [releasing](docs/releasing.md) explains how versions ship. We aren't taking outside contributions for now.

## License

[Apache 2.0](LICENSE)
