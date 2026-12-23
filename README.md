# Dipper

Dipper is a planned CLI for running repeatable business jobs. The owner defines a job in plain files. A person or an agent can propose a change, but code enforces the owner's limits and records the outcome.

**Current state:** the CLI can preview which sold-out products to remove from one collection, and explain why every other product stays. It can save each removal as a proposal for someone to review. The store's owner can approve or reject one, then apply it. Dipper removes the product once and checks the result. An agent in its own container can do the job when asked, with a real OpenAI model or a scripted one. The automated tests use an invented store. The whole job, from the agent's proposal to the approved removal, has also worked in a Shopify development store. It refuses to change a shop with real customers.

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

This starts an invented store with four products, then previews the job in `playground/demo` and saves a proposal in `playground/demo-records`. It connects as an agent called `stock-bot`. One product is sold out. The others stay: one accepts preorders, one has a missing count and one is in stock at a second location. While the demo waits, edit `playground/demo/jobs/hide.json` in another terminal and run `dipper run hide --preview` there again. The demo keeps your edits. Delete `playground/demo*` to start over.

### Define a job

`dipper init` creates a workspace, `dipper validate` names any invalid field, `dipper inspect jobs` lists the jobs, and [examples/hide-sold-out](examples/hide-sold-out) is a complete one. Its rule is in `jobs/hide.json`:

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

The owner's `dipper serve` reads the store and applies the rule itself, so a workspace can't supply its own evidence. It saves each proposal with the exact rule used. Later edits to the workspace don't change it. Running the job again saves new proposals. To repeat a request safely, for example after a crash, give it a name with `dipper run hide --request ID`. The same agent, job and ID always get the first answer.

### Approve or reject it

```sh
dipper show ID --records /path/to/records
dipper approve ID --records /path/to/records    # or reject
```

Only the account running `dipper serve` can do this, using the same folder. The first answer is final. Dipper records it with the account's name. An agent that tries `dipper approve ID` is refused and shown the command for the owner to run. Approving doesn't change the store.

### Apply it

```sh
dipper apply ID --records /path/to/records
```

Only the owner can do this, and only if `serve` was started with `--allow-removals`. Dipper reads the stock again and stops if the product is no longer sold out. It saves the attempt, asks the store once, then checks whether the product has gone. Repeating the command never sends the change again; it says the product was already removed.

If Dipper can't tell what happened, it says the outcome is unknown and exits with 1. Run the command again later to check. To try again, run the job for a new proposal and approve that. `dipper show ID` includes the outcome.

### Connect a store

The store's owner runs `dipper serve` and pipes in a Shopify access token. For example, with a token saved in the macOS keychain:

```sh
security find-generic-password -s dipper-store -w |
  dipper serve --shop https://NAME.myshopify.com --collection gid://shopify/Collection/ID --records /path/to/records --agents /path/to/agents
```

Give the token only `read_products`, `read_inventory` and `read_locations`. `serve` refuses a token that can write, and sends it only to that shop. With `--allow-removals`, the token also needs `write_products`. Shopify can't limit that to one collection, so the token itself could change other products. Dipper's only change is to remove one product from the collection you named. For now the flag works only with the invented store and Shopify development stores, which have no real customers. Keep the records folder outside every workspace. `serve` refuses a folder that other accounts can open.

On a Mac, two commands do this for a development store, using an app from the same Shopify organization. The first asks for the app's client ID and secret without showing the secret, checks them with Shopify and saves them in the keychain. The second gets a token that lasts 24 hours and runs `serve` with `--allow-removals`:

```sh
just save-shopify-login NAME
just serve-shopify NAME COLLECTION_NUMBER
```

### Let an agent connect

List each agent in `agents.json`, inside the records folder:

```json
{
  "stock-bot": {"tools": ["inspect store", "read stock", "run", "show"], "max_run_usd": 0.5}
}
```

`serve` gives each one a connection at `NAME/dipper.sock` in the `--agents` folder. Put that path in the agent's `dipper.json`, under `store.socket`. Its commands can then ask for that one collection, but never receive the token. Dipper checks the tools on every request, so removing one takes effect at once. Restart `serve` to add an agent. `run --preview` needs `read stock`, because it changes nothing.

`max_run_usd` is what one run may spend on a model. Dipper doesn't call models, so the program running the agent enforces it.

### Ask an agent

```sh
just ask-agent monday
docker compose -f agent/compose.yaml exec dipper dipper approve ID --records /records
docker compose -f agent/compose.yaml exec dipper dipper apply ID --records /records
docker compose -f agent/compose.yaml --profile agent down -v    # remove everything
```

This needs Docker. It starts Dipper with the invented store in one container and a [Pi Durable](https://earendil.com/posts/pi-durable/) agent in another. They share only the agent's connection. The agent's tools are the Dipper commands it is allowed. It has no shell, file or web tools. `monday` names the run: repeat it to continue a run that was interrupted, or to see its answer again. The model is a script, so there is no login, cost or network.

To use a real OpenAI model instead, create an API key with a [monthly hard limit](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform) and save it in the macOS keychain. The first command asks for the key without showing it:

```sh
just save-openai-key
just ask-openai tuesday
```

On other systems, set `DIPPER_OPENAI_KEY`. This costs money, up to `max_run_usd` in `agent/agents.json` for each run. It sends the request, the agent's instructions and what its commands print to OpenAI. For now that is the invented store's data. The key stays in a small gateway container, which adds it to model requests and passes on nothing else. The agent never has the key and can reach only the gateway. Set `OPENAI_MODEL` to change the model from `gpt-6.2-sol`. A run that fails is final, so use a new name to try again.

To have that agent work in a Shopify development store, save the store's login first, as in [Connect a store](#connect-a-store). Then:

```sh
just ask-shopify NAME COLLECTION_NUMBER friday
just owner-shopify NAME show ID
just owner-shopify NAME approve ID
just owner-shopify NAME apply ID
just stop-shopify NAME
```

To have the agent woken when something new sells out, instead of asking it:

```sh
just watch-shopify NAME COLLECTION_NUMBER
```

`playground/NAME/workspace/triggers/hide.json` says which job to check, how often, and what to ask the agent. Restart the command after editing it. `dipper watch` does the checking inside the agent's container, so a wake gives the agent no more access than it has. A check uses no model and costs nothing. Each product wakes the agent once, until it is back in stock and sells out again. An interrupted run is continued, and a run that fails three times is dropped with an error. The store's token lasts 24 hours, so restart the command each day for now.

Dipper runs in its own container with the store's token, and the agent can't reach either the token or the store. What the agent reads about the products goes to OpenAI. These records are separate from those of `just serve-shopify`.

**Limit:** Dipper can only tell the owner from an agent if they use different accounts. A program running under the owner's account can approve proposals and may get at the token by other means, such as the keychain. Before letting an agent use a real store, run `serve` under a separate account and give each agent's account access only to its own connection. [scripts/test-accounts.sh](scripts/test-accounts.sh) shows that setup on Linux and tests it. It has not been set up on a Mac yet. Always review with `--records`: without it, `dipper show` trusts whatever connection the workspace names.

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
just test-agent      # check the agent in its container (needs Docker)
```

The tests run the built CLI against an invented store and validate the roadmap. See [AGENTS.md](AGENTS.md) for working rules.

[Apache 2.0](LICENSE)
