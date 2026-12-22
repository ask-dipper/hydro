# Dipper

Dipper helps people run their business. It pulls in their data, does work with it, and puts the result where it's needed.

Describe a job in a file, like “suggest what to order”, and it becomes a command. You or an AI can run it. Dipper checks the suggestions against your limits, asks for a decision and records what happened.

**[Dipper product map](ROADMAP.md)** · What works today, what to prove next, where each part is headed and how AI fits in.

Try the [café, shop and builder](examples/README.md) with invented data. Approved changes go to local files. [Live Shopify reads](connectors/shopify/README.md) are experimental. Schedules and changes to outside systems are still ahead.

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
