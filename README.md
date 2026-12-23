<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/hydro-dark.png">
    <img src="docs/hydro.png" width="190" alt="Hydro">
  </picture>
</h1>

<p align="center"><strong>Run repeatable business jobs from plain files, with every change checked, approved and recorded.</strong></p>

<p align="center">
  You write down a job. A person or an AI agent works out what to change.<br>
  Hydro enforces your limits, waits for your yes, acts once and checks the result.
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="docs/guide.md">Read the guide</a> ·
  <a href="#roadmap">See the roadmap</a> ·
  <a href="https://github.com/ask-dipper/dipper">Meet Dipper</a>
</p>

> [!WARNING]
> **Public preview.** Hydro is early software that changes quickly. Expect bugs, edge cases
> and frequent breaking changes, and read the [changelog](CHANGELOG.md) before you update.
> It changes only the invented store in this repository and Shopify development stores, and
> refuses to change a shop with real customers. When something breaks or looks wrong, please
> [open an issue](https://github.com/ask-dipper/hydro/issues/new).

## What Hydro does

- **Keeps jobs in files you own.** A short JSON file says what the job may touch and which
  rule to follow. `hydro validate` names any field that's wrong.
- **Shows its work.** A preview lists every suggested change with the evidence behind it,
  and explains why everything else stays as it is.
- **Separates asking from approving.** Anyone you allow can propose a change. Only the
  account that holds the store's token can approve it.
- **Acts once.** Before an approved change, Hydro reads the stock again and saves the attempt.
  Repeating the command never repeats the change. If Hydro can't tell what happened, it says so.
- **Gives agents tools, not credentials.** An agent gets only the Hydro commands you list for it.
  It never sees the store's token. AI is optional: every command works without it.
- **Wakes an agent when there's work.** Start one when something new sells out, or at set
  times such as Mondays at 07:30.

## Jobs you can run

| Job | What it proposes | What happens after you approve |
| --- | --- | --- |
| [Hide sold-out products](docs/guide.md#hide-sold-out-products) | Removing each sold-out product from one collection. Preorders and missing counts stay. | Hydro removes the product from the collection, then checks that it's gone. |
| [Reorder stock](docs/guide.md#reorder-stock) | One order, with quantities worked out from sales, stock and deliveries, within your budget. | Hydro writes the order to a CSV file. It sends the order to nobody, so placing it is up to you. |

A reorder shows its arithmetic and marks what an average hides with `?`. This is from the
invented store:

```text
"Lantern Tote" gid://shopify/Product/2003 SKU "DT-03": 45
  - sold 77 in 60 days, about 1.3 a day
  - 12 in stock and 0 on the way, about 9 days' worth; to last 14 days of delivery and 30 after it takes 57, so order 45
  ? one order on 2026-12-02 was 60 of the 77 sold
  ? the last 14 days sold 0.3 a day, against 1.6 before that
  - 45 at 11.00 each is 495.00 USD
```

A person or an agent can propose a different quantity, with a reason. You see both numbers
before you decide.

## Quickstart

Install Go (see [go.mod](go.mod) for the version), [just](https://just.systems) and
[direnv](https://direnv.net), including direnv's shell hook. Then, from a local copy of this repo:

```sh
just setup   # once per clone
just demo
```

The demo starts an invented store with four products, one of them sold out. It needs no
account, token or AI. It connects as an agent called `stock-bot`, previews the hide job,
saves a proposal, then tries to approve its own proposal and is refused.

While the demo waits, open another terminal and be the owner. The demo prints these
commands with the proposal's ID filled in:

```sh
cd playground/demo
hydro approve ID --records ../demo-records
hydro apply ID --records ../demo-records
```

`hydro` works anywhere inside the repository and rebuilds itself when the code changes.
Without direnv, run `scripts/bin/hydro` from the repository's root instead.

## Go further

| To do this | Read |
| --- | --- |
| Write your own hide or reorder job | [Define a job](docs/guide.md#define-a-job) |
| Review, approve and apply a change | [Decide on a proposal](docs/guide.md#decide-on-a-proposal) |
| Use a Shopify development store | [Connect a store](docs/guide.md#connect-a-store) |
| Give an agent its own connection and limits | [Let an agent connect](docs/guide.md#let-an-agent-connect) |
| Run an agent in a container, with a scripted or OpenAI model | [Ask an agent](docs/guide.md#ask-an-agent) |
| Wake an agent when stock runs out or at set times | [Run an agent on a schedule](docs/guide.md#run-an-agent-on-a-schedule) |

**Keep the owner and the agent apart.** Hydro can only tell them apart if they use different
accounts. A program running under your own account can approve proposals. Read
[the limit](docs/guide.md#keep-the-owner-and-the-agent-apart) before you let an agent use a
real store.

## Hydro and Dipper

Hydro works on its own and doesn't need the other two projects.
[Pipelines](https://github.com/ask-dipper/pipelines) loads a brand's data into its warehouse,
and [Dipper](https://github.com/ask-dipper/dipper) answers questions about that data. Hydro
is about acting: making one approved change in a business tool and proving what happened.
They aren't connected to each other today.

## Roadmap

Clone the repository and open [docs/map/index.html](docs/map/index.html) in a browser. It
needs no server.

| Tab | Purpose |
| --- | --- |
| Principles | The rules every design must follow. |
| Map | The capabilities a job may need, not a prescribed architecture. |
| Progress | The order of jobs, what's built and the evidence for it. |
| Build guide | The engineering steps behind the first job. |

## Repository map

```text
cmd/
  hydro/             # The CLI, and tests that run it from end to end
  practice-store/    # The invented store
  reorder-trial/     # Scores an agent's reorder quantities in invented stores
internal/
  broker/            # The owner's process: permissions, proposals, approvals and records
  cli/               # Commands, job files and schedules
  reorder/           # The reorder arithmetic
  stock/             # Stock, sales and the sold-out rule
  shopify/           # The Shopify connector
  practice/          # The invented store's data and behaviour
agent/               # The contained agent, its tools and the gateway that holds the model's key
examples/            # A complete workspace for each job
scripts/             # Demo, development store and test scripts
docs/
  guide.md           # How to use every part of Hydro
  map/               # The roadmap
```

## Contributing

Hydro isn't accepting outside pull requests right now, but
[issues](https://github.com/ask-dipper/hydro/issues) are welcome. The working rules for people
and coding agents are in [AGENTS.md](AGENTS.md).

```sh
just setup           # once per clone: enable the secret check and the hydro command
just check           # lint, run tests and scan for secrets
just test-accounts   # check that an agent's account can't approve (needs Docker)
just test-agent      # check the agent in its container (needs Docker)
```

The tests run the built CLI against an invented store and validate the roadmap. See
[what's changed](CHANGELOG.md).

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
