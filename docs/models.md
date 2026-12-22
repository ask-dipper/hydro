# Shared calculations

Give a calculation a name when several people need the same answer. For the café, “days left” means the number of whole days the current shelf count would cover at last week's pace. You can [try all three examples](../examples/README.md#run-a-shared-calculation).

`dipper models` lists and checks definitions without reading business data or executing Python. `dipper model days-left` reads the selected lists, calculates the result locally and prints JSON. It saves no rows and changes nothing at the source. A model can use a file or a saved query without a sync.

## Define a model

[models/days-left.yaml](../examples/cafe/models/days-left.yaml) names the inputs and what the result must contain:

```yaml
description: Whole days left at last week's pace
file: days-left.sql
inputs:
  shelf:
    reads: stock
    collection: products
    fields: { name: text, on_shelf: integer, sold_last_7_days: integer }
    key: [name]
    require_rows: true
output:
  fields: { name: text, days_left: integer }
  key: [name]
```

[models/days-left.sql](../examples/cafe/models/days-left.sql) contains the calculation:

```sql
SELECT name, on_shelf * 7 / sold_last_7_days AS days_left
FROM shelf
WHERE sold_last_7_days > 0
ORDER BY days_left, name;
```

A week with no sales doesn't tell us how long something will last, so the calculation leaves it out. SQL divides integers here. Two and a half days shows up as two whole days.

## Choose inputs

Each entry in `inputs` names one table. Use short names with letters, digits and underscores. Start with a letter or underscore. Table and field names cannot be distinguished by case alone. Only declared fields are passed in. The calculation can join or compare several tables.

| Source | Settings beside `fields` | What is read |
|---|---|---|
| Workspace file | `reads: stock`, `collection: products` | A list in a `json-file` connection |
| [Saved query](../examples/online-shop/models/net-units.yaml) | `query: reorder-inputs`, `collection: sales`, `last_complete_days: 30` | A fresh answer, with an optional period in the source's time zone |
| [Published SQLite view](../connectors/sqlite/README.md) | `query: published-days`, `collection: shelf_life` | Existing results in a closed database, without syncing |
| [Stored copy](../examples/builder/models/over-quote.yaml) | `sync: bills`, `version: latest`, `max_age: 24h` | A recent version of the list chosen by the sync |
| [Another model](../examples/online-shop/models/sales-report.yaml) | `model: net-units` | The checked result of that calculation |
| Specific copy | `sync: bills`, `version: 1` | Exactly that retained version, with an optional age limit |

A live saved query prompts for read access as usual. Two tables using the same query and period share one answer for this calculation. Nothing caches it between commands. Stored copies follow the [same freshness and access rules as routines](../examples/README.md#replay-a-version).

## Build on a calculation

The shop's [sales report](../examples/online-shop/models/sales-report.yaml) has two tables. One uses the [net-units calculation](../examples/online-shop/models/net-units.yaml) and one uses the list of current names. Its SQL joins them. It doesn't have to know what counts as a return.

```yaml
inputs:
  totals:
    model: net-units
    fields: { variant: text, net_units: integer }
    key: [variant]
```

Choose the fields needed by the next calculation. Their types must match the earlier result. Dipper checks these contracts, all SQL statements and any circular references before opening a source. A calculation can use up to 16 different models, eight levels deep and 64 total input references, including repeated ones.

A shared model runs once per command. Identical query inputs share one answer across the whole calculation. The report includes each nested calculation's definition revision, time and sources, without including its intermediate rows. Changing an earlier definition changes every dependent revision. A routine rechecks the whole chain at approval.

## Check the answer

- `fields` lists required column names and types. Use `text`, `integer` or `boolean`. Append `?` to allow an explicit null, for example `label: 'text?'`. A missing field still fails. Integers must be whole JSON numbers, not quoted numbers or decimals. For money, use whole units such as cents. Nested lists and objects aren't table cells.
- `key` identifies each row. It's required for the output and optional for an input. Use one or more non-nullable text or integer fields. Text keys cannot be blank. Duplicate keys stop the calculation.
- `require_rows: true` stops on an empty list. Otherwise an empty list is a valid result. The required columns must match the SQL result even when it is empty.
- The JSON includes the model name and revision, calculation time, each source and its read time, applicable periods and stored versions, followed by `data`. Model revisions identify the settings and code. Each input reports its own revision. Independent reads can describe different times.

If any required source, field, permission or check fails, Dipper returns no result. Correct the problem and try again. It won't silently use a previous answer.

## Use Python for a local report

Try [finding actions in the builder’s site notes](../examples/README.md#find-actions-in-meeting-notes). For text parsing or a calculation that’s easier to express in Python, keep the same model definition and change `file` to a `.py` file. In a copy of the café, for example, change `models/days-left.yaml` to use `file: days-left.py` and save this in `models/days-left.py`:

```python
def calculate(inputs):
    rows = [
        {"name": row["name"], "days_left": row["on_shelf"] * 7 // row["sold_last_7_days"]}
        for row in inputs["shelf"]
        if row["sold_last_7_days"] > 0
    ]
    return sorted(rows, key=lambda row: (row["days_left"], row["name"]))
```

Run `dipper models` to see which calculations use Python, including through earlier models. Review **every** script in the chain before running `dipper model days-left --allow-python`. The flag applies to this command only. Switch back to the SQL file to use `check-shelf`.

**Python runs with your account's permissions.** It can open files, use the network or make changes. Only run code and a Python installation you trust. Dipper looks up `python3` on your PATH, starts it in an empty temporary folder with a clean environment and isolated startup, and passes the selected fields as input. These precautions prevent some mistakes. They do not sandbox the code.

- Use the standard library. Define `calculate(inputs)`, which receives a dictionary of table names to lists of records. Return a list of dictionaries with exactly the declared fields. Don't print anything. Dipper checks types and keys and withholds script diagnostics, which can include private data.
- Listing checks settings and fields. Python syntax and results are checked only on the explicit run. Each Python step allows up to 64 KiB of code, 16 MiB of encoded input including code, 16 MiB of encoded output and 15 seconds for the interpreter. The common row and field limits below also apply. The interpreter runs without a controlling terminal. Do not prompt for input. These are exchange limits, not limits on what a script can do on your computer.
- Use files, stored versions or earlier models over those sources. An entire chain that includes Python cannot read saved queries directly. It cannot feed a routine: an approval must be able to recheck every calculation without starting a script.
- The report marks each Python step with `"engine": "python3"`. Its revision covers the definition and program text. It doesn't pin the installed interpreter or track anything a script reads outside its declared inputs.

## Feed a routine

Use SQL throughout this calculation. Put `model: days-left` in a [routine](../examples/cafe/routines/check-shelf.yaml) instead of `reads`, `query` or `sync`. Its script receives the same JSON as `dipper model days-left`. Use `data` for the rows and `inputs` for the source details. Run only scripts you trust.

The proposal shows each input and when it was read. Dipper records the proposal and fingerprints of the selected fields and result, without saving the underlying rows. A script can still include sensitive details in its proposals and explanations. Choose fields accordingly.

Before approval Dipper reruns the calculation without rerunning the script. An edit to the definition, changed selected values, a different period, a new latest version or a changed result requires a fresh suggestion. Changes to unrelated file fields don't. If any input is inaccessible, expired or too old, Dipper makes no change.

## SQL limits

Use one SQLite `SELECT`, optionally with ordinary `WITH` clauses. An optional final semicolon can be followed by comments. Use `ORDER BY` for a predictable order. Common aggregates such as `SUM`, `COUNT`, `MIN` and `MAX` and a [small set of functions](../internal/model/sql.go) are available. The statement runs against an in-memory database. It cannot attach another database, edit tables, load extensions or read Dipper's records.

This is for modest lists on a private machine. A model has at most 16 inputs, 64 fields per table, 100,000 rows per table and one million input cells. The output can contain at most 10,000 rows. During the calculation SQLite limits the size of a value or encoded row to 16 KiB. The SQL has a 15-second execution budget, separate from the time spent reading sources. These checks don't make untrusted workspaces safe. Use definitions you trust and treat redirected output like any other private file.
