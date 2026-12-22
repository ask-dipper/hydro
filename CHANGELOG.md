# Changelog

Changes a user would notice. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org).

## [Unreleased]

### Fixed

- An unreadable or oversized trial handover now fails the task check without hiding unauthorized decisions from the grader.

- Workspace definitions and saved documents refuse links outside their folder, pipes and files over 1 MiB. Dipper checks the folders themselves stay inside the workspace.

- A waiting change needs a fresh suggestion if the display changes, even when the underlying numbers are the same. This covers a change of units in `shown_as`.

- A routine can no longer keep Dipper waiting indefinitely or return an unlimited answer. Scripts have 15 seconds, 64 MiB of input, 1 MiB of output and 1,000 proposals and skips combined. A failed run leaves earlier suggestions alone. Routine scripts and Python reports now run without a controlling terminal. They cannot ask questions through `/dev/tty`.

- Routine inputs, file destinations and proposals now refuse repeated JSON field names. A script must use exact proposal field names. Use `[]` for an empty list. Dipper refuses repeated fields in `sets`, `show` and `optional`, so it can't write a field twice when adding a record.

- Direct file routines no longer inherit the full environment, print diagnostics beside an approval or echo the run command in errors. Failed file scripts can still show a short, quoted explanation.

- File-based suggestions now check the whole input at approval, including for additions. Independent suggestions from one run can still be approved together. Older waiting suggestions without file fingerprints need a fresh run.

- Dipper checks and edits the same file contents, and stops if it detects an outside edit or replacement before delivery.

- Two destinations could look identical when `#` appeared in a list name. Dipper now refuses those list names. Older waiting proposals with ambiguous destinations need a fresh run. Completed and interrupted changes keep their original records.

### Added

- The [product map](ROADMAP.md) shows what works today, what agents have demonstrated and the next decision to test with a business.

- [Agent trials](evals/README.md) run café ordering and two returns handovers in disposable workplaces. The same request calls for a review in one case and no review in the other. Guardrails and task completion are scored separately from initiative. Use `just trial-smoke` without a model or choose a worker and an independent judge.

- `dipper validate --uses stock.json` lists the definitions that depend on a file, directly or through other definitions. It works offline.

- `dipper history 2` keeps the exact rolling totals and limits checked at approval alongside the earlier estimate. Older decisions aren't recalculated.

- `dipper approvals --check 2` rechecks a waiting suggestion and shows the current totals without approving or reserving anything.

- `dipper data shelf --compare 1 2` counts changes between two saved versions. Add `--values` to see identifiers and changed fields.

- A sync can keep only the fields you name, check their types and refuse an empty refresh. The café example keeps shelf counts without copying costs. Use a new sync name when changing the fields kept.

- Put `notes:` on an action to share item advice across routines. Dipper shows notes beside blocked changes too and asks for a fresh suggestion if that item's advice changes. Notes must be UTF-8 files of at most 1 MiB inside the workspace's own `notes/` folder.

- `dipper validate` checks workspace definitions and their references offline. JSON-file connections must point to regular files outside `.dipper`. An addition now refuses routine limits on impossible fields or on changes from a previous value.

- The builder’s `commitments` report finds unconfirmed actions in site notes and links each to its original line. Missing owners and dates stay unknown.

- `dipper model <name> --allow-python` runs a trusted local Python calculation on files or saved versions. Dipper flags Python in `models` and keeps it out of routine inputs and approval checks.

- `dipper lesson 1` suggests a reminder from the latest follow-up. Accept it in your own words or as shown, list active advice with `lessons`, and retire it when it stops being useful.

- `dipper follow-up` lists completed changes awaiting a report. Record what you observed with `follow-up 1 --actual "..."` and compare it with the original expectation in history.

- `dipper query reports --view shelf_life` reads selected fields of a published SQLite view. Saved queries, models and routines can use the same report without keeping a second copy.

- Models can reuse other models. The shop’s `sales-report` adds item names to `net-units` using one shared query answer.

- A routine can use `model: days-left` or another shared calculation. Dipper shows the inputs and rechecks each one at approval.

- `dipper models` lists shared calculations. `dipper model <name>` runs read-only SQL over local files, saved queries or stored versions, checking the fields and showing the sources.

- Routines can use a saved version or require a recent refresh. Decisions record the version and fail if it expires or no longer meets the routine’s requirements.

- Refresh a date range with `dipper sync <name> --from … --to …`. Dated syncs keep earlier and later days and show when each part was read.

- `dipper sync` saves a version of a local list or simulated query. See attempts with `dipper syncs` and reopen a version with `dipper data`.

- `max_total` checks the last several days of changes together. The café example limits each order to $500 and the last seven days to $600.

- `dipper check 2` settles an interrupted file change using its original receipt. If the evidence is lost, it asks you to verify independently. It never repeats the change.

- `dipper history` shows proposals and outcomes. Use a number for the original details and decision, or `B1` to see why something was blocked.

- Routines can use a saved query for a rolling period. Dipper checks it again before approval. [Try the shop's reorder routine](examples/README.md#suggest-a-reorder).

- A live Shopify connection can opt into daily fulfilled and returned units by variant with `--reads products,inventory,orders`.

- `dipper connect shopify --live` verifies a read-only store for direct and saved queries about the store and current inventory. The [live trial](connectors/shopify/README.md) prompts for access on each command.

- `dipper query` runs read-only GraphQL files or saved queries against the simulated stores without storing results. [Try a date range](examples/README.md#query-a-simulated-store).

- `dipper connect shopify` sets up a simulated read-only store. `dipper connections` lists local files and simulated stores offline. [Try it](examples/README.md#connect-a-simulated-store).

- A file in `routines/` becomes a `dipper` command that suggests changes and asks before making each one. It can update something or add something new. Try the [examples](examples/README.md).
- Limits on what a change may produce: `min`, `max`, `max_change`, `only` and `never`. Set them on a connection for every routine, and tighten them in a routine.
- `dipper approvals`, `dipper approve` and `dipper reject` handle changes you didn't decide on straight away. Approving checks everything again.
- `dipper help` lists the routines in the current folder.
- `dipper version` prints the version.

[Unreleased]: https://github.com/ask-dipper/dipper/commits/main
