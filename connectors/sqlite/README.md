# Read published SQLite views

Use a calculation your business already maintains. In the [café example](../../examples/README.md#use-a-report-you-already-have), the reporting system calculates days left. Dipper reads the result in place, without running its own sync or guessing what formula the café uses.

## Connect

Publish a **closed, standalone SQLite database** as `sources/reports.db` in a private workspace. Define [connections/reports.yaml](../../examples/cafe/connections/reports.yaml):

```yaml
type: sqlite
file: sources/reports.db
views:
  shelf_life:
    fields: { name: text, days_left: integer }
    key: [name]
    require_rows: true
```

Choose the fields the connection may return. Their names, types, keys and empty-result rules work like [model outputs](../../docs/models.md#check-the-answer). Only explicitly listed views are available. Tables and arbitrary SQL are refused. File access comes from the operating system, so this connector has no interactive login. `dipper connections` lists the allowed views without opening the file.

## Read

```sh
dipper query reports --view shelf_life
dipper query published-days
dipper model reported-days
```

The [saved query](../../examples/cafe/queries/published-days.yaml) is just `connection: reports` and `view: shelf_life`. It returns the same rows as the direct request, sorted by key, under `data.shelf_life`. No date arguments are accepted. Use `query: published-days` in a routine, or [in a model](../../examples/cafe/models/reported-days.yaml) with `collection: shelf_life`.

The read time tells you when Dipper saw the file. The publisher's data version and refresh time are unknown. The revision identifies the requested view, settings and table and view definitions in the file. Editing even an unrelated definition can invalidate a pending suggestion. Dipper reopens the source at approval. If it's gone, has changed meaning or the required values differ, no change is made.

## Publishing rules

- Use a trusted publisher. Publish a finished file by atomic replacement. Don't point this at an active application database or write in place. Use rollback journal mode, not WAL. Sidecars, linked files and a linked `sources` directory are refused.
- Use a simple filename, for example `reports.db`, `reports.sqlite` or `reports.sqlite3`. Names of views and fields use letters, digits and underscores. Start with a letter or underscore.
- Dipper opens just the selected file through a read-only file system. It won't create a journal or write to the database. Views may use the same limited SQL functions as [local models](../../docs/models.md#sql-limits). Use modest reports: at most 10,000 result rows, 64 fields and 16 KiB per SQLite row. The file can have up to 10,000 table and view definitions totalling 4 MiB. Unsupported types, incomplete results and failed checks stop the whole read.
- Publish **only data the local user is entitled to see**. The connection controls Dipper's reads. It doesn't prevent other programs, including trusted routine scripts, from reading files on the same machine. Keep `sources/` out of Git in your own workspace. Protect redirected output. A routine's proposed changes and explanations go into the decision record.

This is a local SQLite connector. It doesn't connect to a hosted warehouse or keep previous versions.
