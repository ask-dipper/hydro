# Examples

Three made-up businesses. They use the same Dipper, and everything that makes them different is in their own files.

| Folder | Command | What it does |
|---|---|---|
| `online-shop` | `ad-budgets` | Changes a number on something that exists |
| `online-shop` | [`reorder`](#suggest-a-reorder) | Uses a saved query to propose an order in a local file |
| `cafe` | `order-stock` | Adds something new |
| `cafe` | [`check-shelf`](#use-a-calculation-in-a-routine) | Uses the days-left model to request a count |
| `builder` | `approve-invoices` | Signs something off, with a limit on a field it doesn't change |
| `builder` | [`check-quotes`](#replay-a-version) | Uses a saved version to flag a difference in an original bill |

Dipper changes files when you approve something, so use a copy. From the repo root:

```sh
just play
cd playground/cafe
../../bin/dipper order-stock
```

Things to try:

- Press Enter instead of answering. Then use `../../bin/dipper approvals`, and `approve` or `reject` with a number.
- Look at the business's `.json` file before and after you say yes. It stands in for a real system.
- Change a limit in `connections/`. A routine can add tighter ones under its own `limits:`, but can't loosen them.
- Leave a change waiting, edit the item in the `.json` file, then try to approve it.
- Make up a fourth business, using only files.

To start over, move the example you tried out of `playground/` and run `just play` again. Keep any files you changed.

## Check a workspace before running it

In `playground/cafe`, run `../../bin/dipper validate`. You should see:

```text
Checked 9 definitions. No scripts ran. Data and access were not checked.
```

Try changing `model: days-left` to `model: missing` in `routines/check-shelf.yaml` and run it again. It names the routine and the missing `models/missing.yaml`. Undo the edit to fix it. In a fresh online shop you'll see which definitions still need `connections/shopify.yaml`. [Connect the simulated store](#connect-a-simulated-store) to supply it.

Dipper checks the `.yaml` files under `connections/`, `queries/`, `syncs/`, `models/` and `routines/`, including ones you haven't run. It checks references, names, required settings, SQL against empty tables, saved queries against their local definitions and whether the requested periods make sense. A saved query with fixed dates can be run by hand with matching dates. A rolling period needs variables. For a published view, the model must name the declared list and use compatible fields. It checks file paths for local JSON connections and routine notes. A missing published database is fine at this stage.

Keep definitions and their documents inside the corresponding folders. A relative link to another file in the same folder works. A linked folder must stay inside the workspace. Use regular files up to 1 MiB for YAML and saved query documents. Model code has a 64 KiB limit.

This is an offline check. Dipper doesn't run scripts, ask for access, read source rows, open saved versions or create history. It can't tell you whether a script works, whether a stored version is recent enough or whether an account actually grants access. Run the corresponding command to check those.

## See what uses a file

Before renaming a file or changing a shared definition, start in `playground/cafe`:

```sh
../../bin/dipper validate --uses stock.json
../../bin/dipper validate --uses models/days-left.sql
```

The first lists the connection, order routine, saved copy and calculation that rely on the file. It also finds `check-shelf` through the calculation. The second narrows the list to `models/days-left.yaml` and `routines/check-shelf.yaml`. A line with `via` names the intermediate definition.

Use the path as written in the workspace, including the folder and extension. Try `notes/invoices.md` in the builder or `queries/sales.graphql` in the connected example shop. Dipper lists declared uses, including shared limits and notes. For files already on disk, it checks for other names for the same file, including links inside the workspace. A file can be used more than one way. An unknown path is an error. A known definition with no users is reported separately.

This checks current definitions offline. Fix any validation errors first so you don't rely on an incomplete list. Dipper doesn't inspect shell commands, follow extra files a script might open or check past decisions.

## Check a waiting suggestion

In a fresh copy of `playground/cafe`, change the coffee's `unit_cost` in `stock.json` from 14 to 13. Run `../../bin/dipper order-stock` and press Enter twice to leave both orders waiting. Try:

```sh
../../bin/dipper approvals --check 2
../../bin/dipper approve 1
../../bin/dipper approvals --check 2
```

The $494 coffee order passes the first check. The only decision here is the $115 oat milk order. Now coffee would take you to $609, over the $600 limit. The second check explains that and leaves the order waiting.

`approvals` alone lists the original suggestions. `--check` reads the inputs again, so a live query can ask for access. It doesn't run the routine script, make a decision, reserve an amount or try a write. Dipper checks again when you approve. Use [`dipper check`](#check-an-interrupted-change) instead if you already approved and don't know what happened.

## Try approving an old suggestion

In a fresh copy of `playground/cafe`, run `../../bin/dipper order-stock` and press Enter to leave the oat milk order waiting. In `stock.json`, change its `on_shelf` count from 10 to 100. Run `../../bin/dipper approve 1`. Dipper refuses the old order. Run `order-stock` again and the order is gone.

For a routine reading a file directly, the script can see the whole file. Even a formatting edit can mean a fresh run. You can still approve several independent changes proposed together. Dipper checks for the exact file its preceding approval wrote and shows the earlier change's number. A manual edit or another routine's write doesn't qualify. Use a [model](../docs/models.md) to select just the fields you need.

## Share notes about an item

In a fresh `playground/online-shop`, run `../../bin/dipper ad-budgets`. Press Enter to leave both decisions waiting. The note about the first week appears beside Summer Sale. The note on Brand Search appears beside a blocked change.

Edit the line under `## Summer Sale` in [`notes/campaigns.md`](online-shop/notes/campaigns.md) to say “Wait for the returns report.” Try `../../bin/dipper approve 1`. Dipper asks for a fresh run. Run `ad-budgets` again. Summer Sale gets the new advice and a new number. Spring Clearance keeps its number. `history 1` still shows the original note.

The [action](online-shop/connections/ads.yaml) names the file with `notes: campaigns.md`. That shares the reminder with every routine changing the same list in the same file, even under another connection name. The identifying field and item name must match exactly. To keep advice specific to one routine, put `notes:` on the [routine instead](builder/routines/approve-invoices.yaml). Both can apply together. Keep notes suitable for everyone with access to this workspace. A note can explain a limit, but only the limit can block a change.

## Limit several changes together

In a fresh copy of the café, run `../../bin/dipper order-stock` and approve the $115 oat milk order. Coffee at $532 is over the $500 per-order limit. Edit the coffee's `unit_cost` in `stock.json` from 14 to 13 and run the routine again.

Coffee would now cost $494, which fits on its own. Dipper still blocks it because $115 + $494 = $609. [The café's connection](cafe/connections/stock.yaml) allows $600 over a rolling seven days:

```yaml
limits:
  cost:
    max: 500
    max_total: { amount: 600, days: 7 }
```

Dipper counts successful changes approved in this workspace in the past 168 hours and reserves unresolved attempts. A waiting proposal hasn't used any of the limit yet. Each approval gets checked again. Different routines and connection names pointing at the same file and list share the limit.

This is a limit on Dipper's recorded changes. It does not count orders already in the file, purchases made elsewhere or records in another copy of the workspace. The routine supplies each cost. A limit cannot tell you whether the script calculated it correctly.

## Look back at a decision

In the copy where you ran a routine, try:

```sh
../../bin/dipper history
../../bin/dipper history 1
../../bin/dipper history B1
```

Choose the numbers from your list. In the café, `1` is the oat milk order. It shows the proposed quantity and cost, the reason, the expected result and any decision. `B1` is the blocked coffee order. The cost was over the limit, so you can't approve it. If the outcome is unknown, Dipper won't send the change again.

To see the difference between the estimate and the decision, start with a fresh café and set the coffee's `unit_cost` to 12. Run `order-stock` and approve both orders, oat milk first. Look at `history 2`. The original coffee estimate used $0 + $456. At approval it was $115 + $456 = $571, under the $600 limit. That's the amount checked, even if a later write failed. The result tells you whether the change was made.

History uses the records in this workspace. It doesn't rerun a script, read the original data or ask for a token. It shows the local computer account that decided, which cannot prove who was at the keyboard.

## Compare expectations with what happened

In a fresh `playground/online-shop`, run `../../bin/dipper ad-budgets` and approve Summer Sale. The routine expects about 13 more sales a week. Imagine the weekly report came back with nine extra sales. Use the number in your history:

```sh
../../bin/dipper follow-up
../../bin/dipper follow-up 1 --actual "Nine extra sales in week one" --source "Weekly report, row 2"
../../bin/dipper follow-up 1 --actual "Correction: eight after returns"
../../bin/dipper history 1
```

The first command lists completed changes with no follow-up yet. Once you report what you saw, the change leaves that list. Use `follow-up 1` to see the expectation beside both reports. The correction doesn't erase the first observation.

You're supplying the observations. Dipper doesn't check the source or claim the change caused the result. Leave out private details: reports are recorded locally and command arguments can appear in shell history.

## Keep a lesson for next time

After [the two reports above](#compare-expectations-with-what-happened), run:

```sh
../../bin/dipper lesson 1
../../bin/dipper lesson 1 --accept 2 --text "Wait for returns before comparing weeks"
../../bin/dipper lessons
../../bin/dipper ad-budgets
```

Here `1` is the original decision and `2` is its second report. Use your own numbers. The first command offers a reminder using the original expectation and the latest observation. Omit `--text` to keep exactly that wording. Nothing is saved as advice until you accept it.

On the next run, look for **Lesson from #1, report 2** beside Summer Sale. Spring Clearance doesn't get it. The original notes and limits still apply. Any routine proposing a change to the same item in this workspace sees the same reminder beside the suggestion. The script itself doesn't receive the reminder.

`../../bin/dipper lesson 1 --retire 2` stops using the advice. A newer follow-up also sets the old lesson aside. If a reminder changed while you were deciding, rerun the routine to see the current advice. History keeps what you saw at the time.

## Check an interrupted change

If history says **Unknown**, don't repeat the change. In the same folder, use the number from history:

```sh
../../bin/dipper check 1
```

This checks a file receipt. It will not resend the change. You can also try it on an ordinary approved or waiting change to see that nothing is repeated. While an outcome is unknown, Dipper blocks further writes to that file.

If the file was replaced again, the receipt was lost or the change predates receipts, there may be no proof. Compare independent records first. Only when you know the outcome, use `check 1 --confirm made --reason "how you verified it"` or `--confirm not-made` with a reason. This records your answer, not another attempt. If you're unsure, leave it unknown.

Keep the workspace and its private `.dipper/` folder together on a local filesystem that supports hard links. Don't edit or copy the hidden records to recover from an interruption.

## Connect a simulated store

Use an empty folder. This exercise makes no network requests. It saves **demo values only** in your operating system's credential store (macOS Keychain or Linux Secret Service). Unlock it first. Never enter a real token.

```sh
dipper connect shopify
```

Enter `example-shop.myshopify.com` and then `demo-shop`. The token won't echo. Inspect `connections/shopify.yaml`: the file describes the store, without the token.

```sh
dipper connections
dipper connect shopify --name outlet
```

For the second store use `outlet.myshopify.com` and `demo-outlet`. Run `dipper connections` again to see both stores. The list shows the last verification, not a live check.

Try running `dipper connect shopify` again. Choose `r` and try `demo-write` to see Dipper refuse write access. Run it once more and choose `v` to verify the original still works.

This simulation is offline. The [live, read-only Shopify trial](../connectors/shopify/README.md) uses a separate workspace and requires an explicit choice.

## Query a simulated store

In the same workspace, create a file named `shop.graphql` with this query:

```graphql
{ shop { name myshopifyDomain ianaTimezone } }
```

Run it against either store:

```sh
dipper query shopify --file shop.graphql
dipper query outlet --file shop.graphql
```

To try a saved query, copy the [example queries](online-shop/queries/) into `queries/` in that workspace. The YAML file chooses the connection and points to a GraphQL file relative to `queries/`. Both files can go in Git.

```sh
dipper query reorder-inputs --from 2026-05-01 --to 2026-05-08
dipper query shopify --file queries/sales.graphql --from 2026-05-01 --to 2026-05-08
```

Both commands return the same data. May 1 is included, May 8 is excluded. For the blue mug, the two sales rows show 34 units fulfilled and 4 returned. Current inventory is 2 units in the north and 4 in the south. Try changing the end date to May 7 to exclude the second sale.

The demo uses a small **simulated GraphQL schema**, not Shopify's live Admin API. It supports `shop`, `variants` and `sales(from: $from, to: $to)`. Sales cover May 2026 in the store's time zone. Each row counts fulfilled and physically returned units by order date and variant, excluding cancelled and test orders. Inventory is current as of `observedAt`, regardless of the sales period. An untracked item has no inventory readings.

Results go to standard output as JSON. The revision identifies the connection, store and query text, including uncommitted edits. Changing only the dates leaves it unchanged. Dipper does not save results. Redirect output yourself if you want to keep it.

## Suggest a reorder

From the repository root, use a new copy of the shop. This exercise needs Python 3 and the simulated connection in **that copy**. If you already have a playground shop, move it aside first so you keep your work.

```sh
just play
cd playground/online-shop
../../bin/dipper connect shopify
# Enter example-shop.myshopify.com and then demo-shop
../../bin/dipper reorder
```

The demo store's calendar is set to May 31, 2026. Its last 30 complete days are May 1 through May 30. The blue mug sold 30 units after returns (34 minus 4). The two locations share 6 units. Dipper suggests **24 mugs**. It skips the gift card because stock is untracked and the sample bowl because no location count is available.

- Press Enter to leave it waiting. Use `../../bin/dipper approvals` to see the source, period, reason and destination again.
- Try adding a comment to `queries/sales.graphql`, then `../../bin/dipper approve 1` (use your proposal number). Even that edit requires a fresh suggestion. Run `../../bin/dipper reorder` again.
- Say yes and look at `orders.json`. Only this file changes. No order leaves your computer. The variant ID identifies an open order, so repeating the routine won't order the same variant again.
- To see the limit work, try a fresh copy with a maximum quantity of 20 in `connections/purchasing.yaml`. Dipper blocks 24.

[The routine](online-shop/routines/reorder.yaml) uses `query: reorder-inputs` instead of `reads:`. Its optional `last_complete_days` sets the period in the source's time zone. Dipper passes the same JSON as `dipper query` to the script's standard input. A script can include `skipped` explanations alongside `proposals`.

Use only scripts you trust. The script sees all selected values and runs as you. Dipper saves the proposal, including any facts in its explanation, and a fingerprint of the answer, not the answer itself. Approval repeats the query without running the script. Any change in the account, definition, period or selected data requires a new proposal. A failed read never authorizes a change.

## Run a shared calculation

In `playground/cafe`, try:

```sh
../../bin/dipper models
../../bin/dipper model days-left
```

At last week's pace, the café has two whole days of oat milk and 15 days of paper cups. Change `on_shelf` for the oat milk from 10 to 20 and run the model again. The answer is five days. Nothing is stored. Restore the count before trying the other café examples.

- In the simulated shop, `model net-units` runs the saved query and reports **30** blue mugs (`v1`) and **7** tea towels (`v2`) after physical returns. Try `model sales-report` for the same calculation with the current names attached. It shares a single query answer with `net-units`.
- In the builder, `sync bills` and then `model over-quote` shows that INV-106 came in $60 above its quote. The model requires a copy no older than 24 hours.

These are [SQL models](../docs/models.md). The YAML files say which inputs and fields to use. The SQL files say how to calculate the answers. Dipper checks the result and shows the source and read time for each input.

## Find actions in meeting notes

Who agreed to check the width of the gate? In `playground/builder`, inspect [the site notes](builder/site-visit.json) and [the Python calculation](builder/models/commitments.py) before running:

```sh
../../bin/dipper models
../../bin/dipper model commitments --allow-python
```

This runs local code with **your permissions**, so only allow Python you trust. The model finds three unchecked boxes. It shows the passage, page, revision and line number for each. The notes name Mina for the roof inspection. **Nobody is named** beside “Confirm the gate width”, so its owner is `null`. Everyone who attended is mentioned in the notes, but attendance doesn't assign the work. The actions are labelled `unconfirmed`. Dipper hasn't created tasks or contacted anyone.

Add ` | owner: Jo` to the end of the gate line in `site-visit.json`, change `revision` to `"4"` and run again. The result now names Jo and points to revision 4. The page revision comes from the notes. The longer model revision identifies the calculation.

This example uses a made-up file and a fixed format, with no Notion connection or AI. `- [ ]` starts an action. Tags after `|` can give an owner or a due date in YYYY-MM-DD form. Completed boxes and ordinary text are ignored. An invalid tag stops the report.

### Keep a particular meeting

Reading the file directly saves no copy. To keep it, run `../../bin/dipper sync visit-notes`. In [the model](builder/models/commitments.yaml), replace `reads: site-visit` and `collection: pages` with `sync: visit-notes` and `version: 1` at the same indentation. Running the model now uses the first saved copy, even after another edit.

The example gives this one page its own file and connection. Move that file aside and both `data visit-notes --version 1` and the model refuse to return the copy. Restore the file afterwards. This checks access to the whole file. Deleting a paragraph doesn't remove it from previous versions. A local copy remains on disk, readable by the computer's owner. Don't sync notes with different readers or access rules this setup can't enforce.

## Use a report you already have

If the café already calculates days left, Dipper can read its report. In a fresh copy of `playground/cafe`, run:

```sh
python3 publish-example.py
../../bin/dipper query reports --view shelf_life
../../bin/dipper model reported-days
../../bin/dipper model days-left
```

[The Python script](cafe/publish-example.py) stands in for a reporting team. Run it once to create a real SQLite file using the made-up counts. It won't overwrite an existing report. Dipper's [read-only connector](../connectors/sqlite/README.md) returns just the name and days left. Both models should show the same four rows.

Change the coffee count in `stock.json` from 4 to 10. Run both models again. The live file calculation now shows three days and the published report still shows one. Reading a report today doesn't tell you when someone last updated it. Restore the count before trying the next example.

## Use a calculation in a routine

Run `../../bin/dipper check-shelf` in a fresh `playground/cafe`. [The routine](cafe/routines/check-shelf.yaml) asks for the same `days-left` calculation you can inspect with `model days-left`. Only croissants and coffee have less than two whole days left. Dipper suggests adding two tasks to `checks.json`.

Approve one and leave the other waiting. In `stock.json`, change the coffee count from 4 to 5. There is still one whole day left. Try approving the waiting task. Dipper asks you to rerun the routine because a count behind the answer changed, even though the rounded result was the same.

The model calculates days left. The routine chooses when to request a count. The connection says what can be added. Only the local task list changes.

## Keep a copy

Try this in a fresh `playground/cafe`:

```sh
../../bin/dipper syncs
../../bin/dipper sync shelf
# Edit stock.json: change Oat Milk's on_shelf from 10 to 6.
../../bin/dipper sync shelf
../../bin/dipper syncs shelf
../../bin/dipper data shelf --version 1
../../bin/dipper data shelf
```

Version 1 still shows 10. The new version shows 6. Both include the time Dipper read the file. Each refresh reads the whole list, so corrections and deletions appear once. If you rename `products` in `stock.json` and sync again, the attempt fails. `dipper syncs` shows the failure beside the last success. Choose `--version 2` explicitly to read that copy. Restore the field name before trying again.

[The café](cafe/syncs/shelf.yaml) keeps the counts it needs to estimate how long supplies will last. It leaves out unit costs and refuses an empty delivery of counts:

```yaml
reads: stock
collection: products
key: [name]
fields: { name: text, on_shelf: integer, sold_last_7_days: integer }
require_rows: true
destination: local
```

Each record needs a distinct key. A key can combine fields, such as `[date, variantId]`. Missing keys, duplicates and broken files stop the refresh. Try changing a count to `"unknown"` in `stock.json`. The refresh tells you which row needs an integer, without printing the value or saving a new version. Restore the count afterwards.

Both checks are optional:

- `fields` lists **everything to keep**, including the key. Without it, Dipper saves every field on every record in the chosen list. With it, each row must include all the named fields. Use the [model types](../docs/models.md): `text`, `integer` or `boolean`. A trailing `?` allows an explicit null, never a missing field. Use non-null text or integers for keys and text for the date field. Dipper reads the whole source answer in memory but writes only the selected fields.
- `require_rows: true` rejects an empty result, including a single empty backfill window. It also prevents reading an empty stored version while the rule applies. For dated history, every contributing read must have returned at least one row. Refresh any earlier empty or unrecorded windows as part of a complete, nonempty range. Leave it out when an empty list is a real answer. Keep JSON files under 64 MiB.

Try `sync bills` in the builder, or `sync spending` in the shop. After connecting the simulated shop, `sync sales` uses [a saved query](online-shop/syncs/sales.yaml) to keep only the sales list. Ordinary queries still save nothing.

**Where it goes.** The default is the last 30 successful versions of each sync, not 30 days. Set `keep_versions: 10` to keep ten from the next successful refresh. Expired versions stay in the list of attempts but their rows are removed. A change to the source, query text, collection, `date_field`, key or selected fields and types needs a new sync name. Changing a definition doesn't erase earlier copies. Local storage is under `.dipper/data/<connection>/<sync>/`, separate from decisions in `.dipper/state.db`. Both are ignored by Git. Nothing runs on a schedule.

Use this only on a private computer with data you control. These are ordinary local files, not encrypted archives. Keep the source readable and the definition in place to reopen a version. Dipper checks access again, but anyone who can read the files directly can bypass the CLI. Dipper refuses to sync live services.

## Compare two versions

After the café refreshes above, ask what changed:

```sh
../../bin/dipper data shelf --compare 1 2
../../bin/dipper data shelf --compare 1 2 --values
```

The first command counts changes without displaying any rows. The second shows the identifiers of records on just one side and the changed fields of records that match. In this case:

```text
Changed: {"name":"Oat Milk"}
  on_shelf: 10 → 6
```

Choose the older version first. Dipper uses the sync key, so moving a row doesn't count as a change. It compares values exactly, including how numbers were written. `10` and `10.00` differ. An absent field differs from `null`. Adding dates to a report can add rows without any new activity. Dipper shows the periods rather than assuming a record was created or deleted.

Both versions must still be available to you. No refresh runs. You can compare two explicit versions even after a later refresh failed. Treat the output of `--values` like the source data.

## Fill in earlier days

In a fresh copy of the shop with the simulated store connected, start with the last part of May. Then fill in the first week and recheck a few days in the middle:

```sh
../../bin/dipper sync sales --from 2026-05-08 --to 2026-05-31
../../bin/dipper sync sales --from 2026-05-01 --to 2026-05-08
../../bin/dipper sync sales --from 2026-05-03 --to 2026-05-09
../../bin/dipper syncs sales
../../bin/dipper data sales
```

The first version has one row. The second and third have four each. The third read replaced May 3 through 8, including any corrections or removals. It didn't add those sales again. The JSON `coverage` shows the dates and read time for each part, including periods with no sales. `--to` is the first day left out.

[The definition](online-shop/syncs/sales.yaml) uses `date_field: date` and includes that field in the key. With no flags, Dipper refreshes the last 30 complete store days and keeps previously read days outside that range. New periods must touch or overlap what's already there so Dipper won't mistake missing history for zero sales. The demo covers May 1 through 30, 2026. Inventory is a current reading, so it can't be backfilled.

This retrieves what the source says **now** about those dates. To see what Dipper knew at an earlier decision, use the version saved then.

## Replay a version

In a fresh `playground/builder`:

```sh
../../bin/dipper sync bills
# In invoices.json, change INV-106's amount from 310 to 250.
../../bin/dipper sync bills
../../bin/dipper check-quotes
```

The builder wants to understand what changed. [The routine](builder/routines/check-quotes.yaml) uses `sync: bills` and `version: 1`. Although the new amount matches the quote, the original was $60 higher. Dipper suggests adding a question about that $60 to `questions.json`. It doesn't send anything or approve the bill.

Change `version: 1` to these two lines to use a recent copy instead:

```yaml
version: latest
max_age: 24h
```

Now the routine finds no difference. If the last attempt failed, or **any part** of the copy was read more than 24 hours ago, it stops before running the script. Dipper measures elapsed time since the read, not how recently someone updated the source.

Use whole seconds (`30s`), minutes (`15m`) or hours (`24h`). A specific version doesn't need an age limit. A routine using `latest` does. The script receives the same JSON as `dipper data`. Before approval Dipper checks the copy again. An expired version can't be approved. With `latest`, even a newer copy with identical numbers needs a fresh suggestion.
