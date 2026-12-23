# Changelog

## [Unreleased]

- Start fresh with a Go template and an [interactive roadmap](docs/map/index.html). The previous CLI and examples are no longer included.
- Add `dipper init` to create a versioned `dipper.json` without replacing an existing one, and `dipper validate` to name its invalid fields.
- Add `dipper run JOB --preview` to show which sold-out products a job would remove from a collection and why the others stay. The rule lives in `jobs/JOB.json`, which `dipper validate` also checks.
- Add `dipper serve` to keep a Shopify token in its owner's process and answer read-only requests for one collection. `dipper inspect store` and `dipper read stock` show what it allows and what it read.
- Add `dipper run JOB` to save each suggested removal as a proposal in the owner's folder, and `dipper show ID` to show it with its evidence. `dipper serve` reads the stock and applies the rule itself, and needs `--records FOLDER`.
- Add `dipper approve ID` and `dipper reject ID` for the store's owner. They use a connection inside the private `--records` folder. Workspaces have no way to decide. The first answer is final and records who gave it.
- Add `dipper apply ID` for the owner to make an approved change. It checks the stock again, sends the change at most once and reads the store to confirm it. If it can't tell what happened, it says so. This needs `dipper serve --allow-removals`, which works only with the invented store and Shopify development stores for now.
- Add `just save-shopify-login` and `just serve-shopify` to connect a Shopify development store from a Mac.
- Add `dipper run JOB --preview` for a reorder job. It works out how many to buy from sales, stock and deliveries, shows the arithmetic, and lists what an average hides. `examples/reorder` is an example.
- `dipper run JOB` proposes a reorder as one order, if the owner sets a limit with `dipper serve --order-budget AMOUNT`. `--changes FILE` proposes other quantities, each with a reason that the owner sees beside the arithmetic. `dipper apply` writes an approved order to a CSV file, once, and sends it to nobody. Dipper then counts it as on the way, so it isn't bought twice.
- A reorder job can have `notes`, a list of what the owner knows and the store doesn't. The preview shows them, and code never acts on them.
- The contained agent can read sales and propose an order with its own quantities. `scripts/reorder-trial.sh` measures whether they beat the arithmetic, in invented stores whose future is known.
- `dipper watch` can wake an agent at set times, such as Mondays at 07:30, with `at` in the trigger's file. After a gap it runs once, for the newest time it missed.
- `dipper list --records FOLDER` shows what is waiting for the owner.
- `dipper serve --app-login` reads a Shopify app's login instead of a token, and gets a new token when one runs out. `just start-shopify` uses it to keep an agent's schedule going in the background, also after a restart.
- `dipper reject` takes `--because REASON`. For 30 days, Dipper shows the owner's answer instead of proposing the same thing again.
- Add `dipper read sales --days N`, which shows what sold each day and nothing about who bought it. An agent needs the new `read sales` tool, and the store's token needs `read_orders`.
- Add `just fill-test-store` to give a Shopify development store invented past orders.
- Add `just restore-test-store` to put 20 test products, their stock and their deliveries back to a known state in a Shopify development store.
- Add `dipper watch TRIGGER`. It checks a job on the schedule in `triggers/TRIGGER.json`, and starts an agent only when the job would change something new. `just watch-shopify` runs it for a development store.
- Running a job again now returns a proposal that is still waiting for a decision, instead of saving a second one for the same change.
- Add `just ask-shopify`, `just owner-shopify` and `just stop-shopify` to have the contained agent work in a development store.
- Add `just test-accounts` to check with two Linux accounts that an agent can propose but not approve.
- Give each agent its own connection. The owner lists agents, their tools and a spending limit in `agents.json` in the records folder, and `dipper serve --agents FOLDER` replaces `--socket`. Dipper checks the list on every request, and each proposal names its agent. `dipper inspect agent` shows an agent its own entry.
- Add `dipper run JOB --request ID`. Repeating a request returns its first answer, even if Dipper stopped halfway through it.
- Add a [Pi Durable agent](agent) that runs in its own container with Dipper commands as its only tools. Try it with a scripted model using `just ask-agent RUN`, and check it with `just test-agent`.
- Add `dipper inspect jobs` to list the jobs in a workspace. The agent is told about them when it starts.
- Add `just save-openai-key` to save an OpenAI key in the macOS keychain.
- Add `just ask-openai RUN` to give the agent a real OpenAI model. A gateway container holds the key and is the only thing the agent can reach.
- Add `just demo` to preview the job against an invented store.
