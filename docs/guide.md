# Hydro guide

How to use every part of Hydro. Start with the [quickstart](../README.md#quickstart) if you
haven't run the demo yet.

- [Define a job](#define-a-job): [hide sold-out products](#hide-sold-out-products) or [reorder stock](#reorder-stock)
- [Save a proposal](#save-a-proposal)
- [Decide on a proposal](#decide-on-a-proposal)
- [Apply it](#apply-it)
- [Connect a store](#connect-a-store)
- [Let an agent connect](#let-an-agent-connect)
- [Ask an agent](#ask-an-agent)
- [Run an agent on a schedule](#run-an-agent-on-a-schedule)
- [Keep the owner and the agent apart](#keep-the-owner-and-the-agent-apart)

Commands exit 0 on success, 1 on failure and 2 for a mistake in the command line.

`just demo` keeps its workspace in `playground/demo` and its records in
`playground/demo-records`. While it waits, you can edit `playground/demo/jobs/hide.json` in
another terminal and run `hydro run hide --preview` there again. It keeps your edits. Delete
`playground/demo*` to start over.

## Define a job

A workspace is a folder with a `hydro.json` and one file for each job in `jobs/`.
`hydro init` creates `hydro.json`, `hydro validate` names any invalid field and
`hydro inspect jobs` lists the jobs. Never put credentials in a workspace.

### Hide sold-out products

[examples/hide-sold-out](../examples/hide-sold-out) is a complete workspace. Its rule is in
`jobs/hide.json`:

| Field | Meaning |
| --- | --- |
| `remove_from_collection` | The collection's Shopify ID. |
| `when_sold_out.max_available` | The highest count, for any variant at any location, that still means sold out. |
| `when_sold_out.keep_preorders` | Whether to keep a product that accepts orders when none is available. |

A missing count always keeps the product, whatever the rule says.

### Reorder stock

[examples/reorder](../examples/reorder) is a complete workspace. Its settings are in
`jobs/reorder.json`:

| Field | Meaning |
| --- | --- |
| `reorder_in_collection` | The collection's Shopify ID. |
| `sales_days` | How many whole days of sales set the pace, from 7 to 60. |
| `min_history_days` | The least history a product needs before Hydro suggests a quantity. |
| `delivery_days` | How long a delivery takes. |
| `cover_days` | How long the order should last after it arrives. |
| `notes` | Optional. What you know and the store doesn't. The preview shows these. Code never acts on them. |

Hydro suggests an order only when the stock, with what's already on the way, won't outlast a
delivery. The quantity is the daily pace times delivery and cover days, less what's in stock
and on the way. A product with a missing count, no sales or too little history gets a reason
instead of a quantity.

Lines marked `?` are doubts that the arithmetic ignores, such as one unusually large order,
many returns or a pace that changed. They never change the quantity. They're there for the
person or agent who decides.

To propose other quantities, give a reason for each by SKU. Use 0 to leave a product out:

```sh
echo '{"DT-03": {"quantity": 15, "why": "One order was 60 of the 77 sold"}}' |
  hydro run reorder --changes -
```

`--changes` also takes the name of a file. `hydro show ID` shows the new quantity, the reason
and the original arithmetic together.

`hydro read sales --days N` shows what sold on each of the last 1 to 60 whole days, and
nothing about who bought it.

## Save a proposal

```sh
hydro run hide --preview   # show what would change and why, without saving
hydro run hide             # save one proposal for each suggested removal
hydro run reorder          # save the whole order as one proposal
hydro show ID              # show what would change, why, and the evidence
```

The owner's `hydro serve` reads the store and applies the rule itself, so a workspace can't
supply its own evidence. It saves each proposal with the exact rule used. Later edits to the
workspace don't change it.

Running a job again returns the proposal that's still waiting, if it's for the same change.
To repeat a request safely, for example after a crash, give it a name with
`hydro run hide --request ID`. The same agent, job and ID always get the first answer.

An order can be proposed only if `serve` was started with `--order-budget AMOUNT`. Hydro
refuses an order that costs more. It also refuses one with a product that has no cost in the
store, because it can't check the total. Add the cost, or leave the product out with a change
to 0.

## Decide on a proposal

```sh
hydro list --records /path/to/records          # show what is waiting
hydro show ID --records /path/to/records
hydro approve ID --records /path/to/records
hydro reject ID --records /path/to/records --because "Discontinued"
```

Only the account running `hydro serve` can do this, using the same folder. The first answer
is final. Hydro records it with the account's name. An agent that tries `hydro approve ID` is
refused and shown the command for the owner to run. Approving doesn't change the store or
write an order.

`--because` is optional. For 30 days after a rejection, Hydro shows your answer instead of
proposing the same thing again.

Always review with `--records`. Without it, `hydro show` trusts whatever connection the
workspace names.

## Apply it

```sh
hydro apply ID --records /path/to/records
```

Only the owner can do this.

**A removal** also needs `serve` to be started with `--allow-removals`. Hydro reads the stock
again and stops if the product is no longer sold out. It saves the attempt, asks the store
once, then checks whether the product has gone. Repeating the command never sends the change
again; it says the product was already removed.

If Hydro can't tell what happened, it says the outcome is unknown and exits with 1. Run the
command again later to check. To try again, run the job for a new proposal and approve that.
`hydro show ID` includes the outcome.

**An order** is checked again against the budget, stock and costs, then written once to
`ID.order.csv` in the records folder. Hydro sends it to nobody. From then until its delivery
is due, Hydro counts it as on the way, so the next run doesn't order it again. If writing was
interrupted, repeating the command finishes it.

## Connect a store

The store's owner runs `hydro serve` and pipes in a Shopify access token. For example, with a
token saved in the macOS keychain:

```sh
security find-generic-password -s hydro-store -w |
  hydro serve --shop https://NAME.myshopify.com --collection gid://shopify/Collection/ID --records /path/to/records --agents /path/to/agents
```

Give the token only `read_products`, `read_inventory` and `read_locations`, plus `read_orders`
for the reorder job. `serve` refuses a token that can write, and sends it only to that shop.
Keep the records folder outside every workspace. `serve` refuses a folder that other accounts
can open.

| Option | What it adds |
| --- | --- |
| `--allow-removals` | Lets approved removals change the store. The token also needs `write_products`. Works only with the invented store and Shopify development stores, which have no real customers. |
| `--order-budget AMOUNT` | Lets orders up to that cost be proposed. |
| `--app-login` | Reads a Shopify app's `CLIENT_ID:SECRET` instead of a token, and gets a new token before the current one runs out. |

Shopify can't limit `write_products` to one collection, so the token itself could change other
products. Hydro's only change is to remove one product from the collection you named.

### On a Mac, with a development store

Two commands do this for a development store, using an app from the same Shopify organization:

```sh
just save-shopify-login NAME
just serve-shopify NAME COLLECTION_NUMBER
```

The first asks for the app's client ID and secret without showing the secret, checks them with
Shopify and saves them in the keychain. The second runs `serve` with that login,
`--allow-removals` and an order budget of 2000 in the store's currency. Set
`HYDRO_ORDER_BUDGET` to change the budget. It renews the store's token by itself, so it can
keep running.

To have something to work with, `just restore-test-store NAME` puts 20 test products, their
stock and their deliveries in a known state. `just fill-test-store NAME` adds 60 days of
invented past orders. It needs an app of its own, explained in
[the script](../scripts/test-store/orders.sh). Both change the store.

## Let an agent connect

List each agent in `agents.json`, inside the records folder:

```json
{
  "stock-bot": {"tools": ["inspect store", "read stock", "run", "show"], "max_run_usd": 0.5}
}
```

`serve` gives each one a connection at `NAME/hydro.sock` in the `--agents` folder. Put that
path in the agent's `hydro.json`, under `store.socket`. Its commands can then ask for that one
collection, but never receive the token. Hydro checks the tools on every request, so removing
one takes effect at once. Restart `serve` to add an agent. `run --preview` needs `read stock`,
because it changes nothing. The reorder job also needs `read sales`.

`max_run_usd` is what one run may spend on a model. Hydro doesn't call models, so the program
running the agent enforces it.

## Ask an agent

```sh
just ask-agent monday
docker compose -f agent/compose.yaml exec hydro hydro approve ID --records /records
docker compose -f agent/compose.yaml exec hydro hydro apply ID --records /records
docker compose -f agent/compose.yaml --profile agent down -v    # remove everything
```

This needs Docker. It starts Hydro with the invented store in one container and a
[Pi Durable](https://earendil.com/posts/pi-durable/) agent in another. They share only the
agent's connection. The agent's tools are the Hydro commands it is allowed. It has no shell,
file or web tools. `monday` names the run: repeat it to continue a run that was interrupted,
or to see its answer again. The model is a script, so there is no login, cost or network.

### With an OpenAI model

Create an API key with a
[monthly hard limit](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform)
and save it in the macOS keychain. The first command asks for the key without showing it:

```sh
just save-openai-key
just ask-openai tuesday
```

On other systems, set `HYDRO_OPENAI_KEY`. This costs money, up to `max_run_usd` in
`agent/agents.json` for each run. It sends the request, the agent's instructions and what its
commands print to OpenAI. Here that is the invented store's data. The key stays in a small
gateway container, which adds it to model requests and passes on nothing else. The agent never
has the key and can reach only the gateway. Set `OPENAI_MODEL` to change the model from
`gpt-6.2-sol`. A run that fails is final, so use a new name to try again.

### In a development store

Save the store's login first, as in [Connect a store](#on-a-mac-with-a-development-store). Then:

```sh
just ask-shopify NAME COLLECTION_NUMBER friday
just owner-shopify NAME list
just owner-shopify NAME show ID
just owner-shopify NAME approve ID      # or: reject ID "REASON"
just owner-shopify NAME apply ID
just stop-shopify NAME
```

Hydro runs in its own container with the store's login, and the agent can't reach either the
login or the store. What the agent reads about the products and their sales goes to OpenAI.
These records are separate from those of `just serve-shopify`. An applied order is also copied
to `playground/NAME/orders`.

## Run an agent on a schedule

`hydro watch` wakes an agent as a file in the workspace's `triggers/` folder says. A trigger
names the job and what to ask the agent, and says when in one of two ways:

| Field | What it does |
| --- | --- |
| `check_every_minutes` | Checks the hide job this often, and wakes the agent only when something new sells out. A check uses no model and costs nothing. [Example](../examples/hide-sold-out/triggers/hide.json). |
| `at` | Wakes the agent at a time of day, in a time zone, on the days you name. The reorder job needs this one. [Example](../examples/reorder/triggers/reorder.json). |

For a development store, run a trigger in this terminal or in the background:

```sh
just watch-shopify NAME COLLECTION_NUMBER            # the hide trigger, until Ctrl-C
just start-shopify NAME COLLECTION_NUMBER reorder    # in the background, also after a restart
just logs-shopify NAME                               # what the agent did
just stop-shopify NAME                               # stop it and keep the records
```

Each wake costs money, up to the agent's `max_run_usd`. The triggers are in
`playground/NAME/workspace/triggers`. Run the command again after editing one.

- **Each sold-out product wakes the agent once,** until it's back in stock and sells out again.
- **Missed times run once.** After a gap, Hydro runs only the newest time it missed. Starting a
  trigger for the first time doesn't make up earlier ones.
- **An interrupted run is continued.** A run that fails three times is dropped with an error.
- **A wake gives no extra access.** The watch runs inside the agent's container, with the
  agent's own connection.

## Keep the owner and the agent apart

Hydro can only tell the owner from an agent if they use different accounts. A program running
under the owner's account can approve proposals and may get at the token by other means, such
as the keychain.

Before letting an agent use a real store, run `serve` under a separate account and give each
agent's account access only to its own connection.
[scripts/test-accounts.sh](../scripts/test-accounts.sh) shows that setup on Linux and tests it.
It has not been set up on a Mac yet.
