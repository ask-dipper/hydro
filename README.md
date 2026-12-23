# Dipper

Dipper is a planned CLI for running repeatable business jobs. The owner defines a job in plain files. A person or an agent can propose a change, but code enforces the owner's limits and records the outcome.

**Current state:** the CLI can preview which sold-out products to remove from one collection, and explain why every other product stays. It can save each removal as a proposal for someone to review. The store's owner can approve or reject one. Dipper cannot change a store yet. It has been tested against an invented store, not a live one.

## Try it

Install Go, [just](https://just.systems) and [direnv](https://direnv.net), including direnv's shell hook. Then, from the repository root:

```sh
just setup      # once per clone
dipper --help
```

`dipper` works anywhere inside the repository and rebuilds itself when the code changes. Without direnv, run `scripts/bin/dipper` instead.

### First demo

```sh
just demo
```

This starts an invented store with four products, then previews the job in `playground/demo` and saves a proposal in `playground/demo-records`. One product is sold out. The others stay: one accepts preorders, one has a missing count and one is in stock at a second location. While the demo waits, edit `playground/demo/jobs/hide.json` in another terminal and run `dipper run hide --preview` there again. The demo keeps your edits. Delete both folders to start over.

### Define a job

`dipper init` creates a workspace, `dipper validate` names any invalid field, and [examples/hide-sold-out](examples/hide-sold-out) is a complete one. Its rule is in `jobs/hide.json`:

| Field | Meaning |
| --- | --- |
| `remove_from_collection` | The collection's Shopify ID. |
| `when_sold_out.max_available` | The highest count, for any variant at any location, that still means sold out. |
| `when_sold_out.keep_preorders` | Whether to keep a product that accepts orders when none is available. |

A missing count always keeps the product, whatever the rule says.

### Save a proposal

```sh
dipper run hide        # save one proposal for each suggested removal
dipper show ID         # show what would change, why, and the stock when it was read
```

The owner's `dipper serve` reads the store and applies the rule itself, so a workspace can't supply its own evidence. It saves each proposal with the exact rule used. Later edits to the workspace don't change it. Running the job again saves new proposals.

### Approve or reject it

```sh
dipper show ID --records /path/to/records
dipper approve ID --records /path/to/records    # or reject
```

Only the account running `dipper serve` can do this, using the same folder. The first answer is final. Dipper records it with the account's name. An agent that tries `dipper approve ID` is refused and shown the command for the owner to run. Approving doesn't change the store yet.

### Connect a store

The store's owner runs `dipper serve` and pipes in a Shopify access token. For example, with a token saved in the macOS keychain:

```sh
security find-generic-password -s dipper-store -w |
  dipper serve --shop https://NAME.myshopify.com --collection gid://shopify/Collection/ID --socket /path/to/store.sock --records /path/to/records
```

Give the token only `read_products`, `read_inventory` and `read_locations`. `serve` refuses a token that can write, and sends it only to that shop. Put the socket's path in the workspace's `dipper.json`, under `store.socket`. Workspace commands can then ask for that one collection, but never receive the token. Keep the records folder outside every workspace. `serve` refuses a folder that other accounts can open.

**Limit:** Dipper can only tell the owner from an agent if they use different accounts. A program running under the owner's account can approve proposals and may get at the token by other means, such as the keychain. Before letting an agent use a real store, run `serve` under a separate account and give the agent's account access only to the socket. [scripts/test-accounts.sh](scripts/test-accounts.sh) shows that setup on Linux and tests it. It has not been set up on a Mac yet. Always review with `--records`: without it, `dipper show` trusts whatever connection the workspace names.

Never put credentials in a workspace. Commands exit 0 on success, 1 on failure and 2 for a mistake in the command line.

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
just test-accounts   # check that an agent's account cannot approve (needs Docker)
```

The tests run the built CLI against an invented store and validate the roadmap. See [AGENTS.md](AGENTS.md) for working rules.

[Apache 2.0](LICENSE)
