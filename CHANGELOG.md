# Changelog

## [Unreleased]

- Add a [guide](docs/guide.md) to every part of Hydro, and make the README a short introduction.
- Start fresh with a Go template and an [interactive roadmap](docs/map/index.html). The previous CLI and examples are no longer included.
- Add `hydro init` to create a versioned `hydro.json` without replacing an existing one, and `hydro validate` to name its invalid fields.
- Add `hydro run JOB --preview` to show which sold-out products a job would remove from a collection and why the others stay. The rule lives in `jobs/JOB.json`, which `hydro validate` also checks.
- Add `hydro serve` to keep a Shopify token in its owner's process and answer read-only requests for one collection. `hydro inspect store` and `hydro read stock` show what it allows and what it read.
- Add `hydro run JOB` to save each suggested removal as a proposal in the owner's folder, and `hydro show ID` to show it with its evidence. `hydro serve` reads the stock and applies the rule itself, and needs `--records FOLDER`.
- Add `hydro approve ID` and `hydro reject ID` for the store's owner. They use a connection inside the private `--records` folder. Workspaces have no way to decide. The first answer is final and records who gave it.
- Add `hydro apply ID` for the owner to make an approved change. It checks the stock again, sends the change at most once and reads the store to confirm it. If it can't tell what happened, it says so. This needs `hydro serve --allow-removals`, which works only with the invented store and Shopify development stores for now.
- Add `just save-shopify-login` and `just serve-shopify` to connect a Shopify development store from a Mac.
- Add `hydro run JOB --preview` for a reorder job. It works out how many to buy from sales, stock and deliveries, shows the arithmetic, and lists what an average hides. `examples/reorder` is an example.
- `hydro run JOB` proposes a reorder as one order, if the owner sets a limit with `hydro serve --order-budget AMOUNT`. `--changes FILE` proposes other quantities, each with a reason that the owner sees beside the arithmetic. `hydro apply` writes an approved order to a CSV file, once, and sends it to nobody. Hydro then counts it as on the way, beside any delivery the store expects, so it isn't bought twice. If you also enter the order in the store, a warning says both are counted.
- A reorder job can have `notes`, a list of what the owner knows and the store doesn't. The preview shows them, and code never acts on them.
- The contained agent can read sales and propose an order with its own quantities. `scripts/reorder-trial.sh` measures whether they beat the arithmetic, in invented stores whose future is known.
- `hydro watch` can wake an agent at set times, such as Mondays at 07:30, with `at` in the trigger's file. After a gap it runs once, for the newest time it missed.
- `hydro list --records FOLDER` shows what is waiting for the owner.
- `hydro serve --app-login` reads a Shopify app's login instead of a token, and gets a new token when one runs out. `just start-shopify` uses it to keep an agent's schedule going in the background, also after a restart.
- `hydro reject` takes `--because REASON`. For 30 days, Hydro shows the owner's answer instead of proposing the same thing again.
- Add `hydro read sales --days N`, which shows what sold each day and nothing about who bought it. An agent needs the new `read sales` tool, and the store's token needs `read_orders`.
- Add `just fill-test-store` to give a Shopify development store invented past orders.
- Add `just restore-test-store` to put 20 test products, their stock and their deliveries back to a known state in a Shopify development store.
- Add `hydro watch TRIGGER`. It checks a job on the schedule in `triggers/TRIGGER.json`, and starts an agent only when the job would change something new. `just watch-shopify` runs it for a development store.
- Running a job again now returns a proposal that is still waiting for a decision, instead of saving a second one for the same change.
- Add `just ask-shopify`, `just owner-shopify` and `just stop-shopify` to have the contained agent work in a development store.
- Add `just test-accounts` to check with two Linux accounts that an agent can propose but not approve.
- Give each agent its own connection. The owner lists agents, their tools and a spending limit in `agents.json` in the records folder, and `hydro serve --agents FOLDER` replaces `--socket`. Hydro checks the list on every request, and each proposal names its agent. `hydro inspect agent` shows an agent its own entry.
- Add `hydro run JOB --request ID`. Repeating a request returns its first answer, even if Hydro stopped halfway through it.
- Add a [Pi Durable agent](agent) that runs in its own container with Hydro commands as its only tools. Try it with a scripted model using `just ask-agent RUN`, and check it with `just test-agent`.
- Add `hydro inspect jobs` to list the jobs in a workspace. The agent is told about them when it starts.
- Add `just save-openai-key` to save an OpenAI key in the macOS keychain.
- Add `just ask-openai RUN` to give the agent a real OpenAI model. A gateway container holds the key and is the only thing the agent can reach.
- Add `just demo` to preview the job against an invented store.
