---
concept: editable-dataset
area: data
status: draft
summary: "A dataset whose rows people and functions create and change directly."
---

# Editable dataset

A dataset whose rows people and functions create and change directly.

It is where a business keeps records that no other system owns, such as promotion plans, budgets, targets, account mappings and corrections. One row is a **record**.

## Shape

```yaml
kind: dataset
name: promotion_plans
description: One row for each planned promotion.
editable: true
grain: [plan_id]
columns:
  plan_id: { type: string, generated: true }
  title: { type: string, required: true, maxLength: 160 }
  discount: { type: integer, required: true, min: 0, max: 100 }
  status: { type: string, values: [draft, ready, canceled], default: draft, needs_person: true }
```

A record as the CLI prints it:

```yaml
address: record/promotion_plans.8f2k
version: 3
values: { plan_id: 8f2k, title: Spring sale, discount: 15, status: draft }
changed_by: person/maya_chen
```

## Making one without an engineer

An account manager can keep their own list of accounts and types, and use it to group sales.

1. A [group](../kernel/group.md) lets them publish editable datasets under a name pattern, such as `dataset/sales_*`, and work with the records in them.
2. They describe the columns in a form, or ask an agent to. The platform writes the definition and publishes it as a normal [change](../kernel/change.md).
3. They add records by typing, pasting or importing a small file.
4. The owner of the sales [cube](../bi/cube.md) adds a [join](../bi/cube.md#joins) to it, once. Later edits to the list need no further help.

An account missing from the list is shown as unmatched. Its sales are never dropped.

Because the group already covers the pattern, a new dataset under it gives nobody more access than they had.

## Operations

`record.get`, `record.search` and `record.history` read. `record.create`, `record.update`, `record.decide`, `record.restore` and the planned `record.delete` write.

## Rules

### Where the data lives

- Records live in the [operational store](../kernel/workspace.md), which is their system of record.
- Live records work without a warehouse. When one is connected, records are copied to it as [publications](publication.md), on a schedule the dataset sets. Metrics and pipelines read the copy, and results show how current it is. Apps and `record` operations read the live record.
- An editable dataset has no [pipeline](pipeline.md). Nothing else writes its rows, and nobody edits the warehouse copy.
- This is the only way to make a table by hand. The warehouse has no scratch area for people to write to.
- It is for records people work with, not bulk loads. Size and write rate are limited.

### Saving

- An update names the version it was based on. If someone has since changed the same column, nothing is saved, and a fresh read shows the current values and who changed them. This keeps business data out of refusal logs.
- If they changed only other columns, both edits are kept and the person is told.
- One call can save several records. All of them are saved, or none.
- Values are checked against the columns before saving.
- Every save records who made it, when, the old and new values, and the app, run or conversation it came from.
- Restoring an old version is a new save. Deleting a record keeps its history. Erasing personal data removes it from history and the warehouse copy too.

### Access

- [Groups](../kernel/group.md) give access to each operation, so reading and editing are separate.
- A [policy](../kernel/policy.md) can block an edit or require [approval](../kernel/approval.md) for it, such as any discount above 40.
- People cannot change values hidden from them. A conflict on a hidden column says that something changed, not what.

### Columns that need a person

`needs_person: true` marks a column whose value stands for someone's decision, such as `status`.

- A person changes it directly, through the CLI or a standard component. An agent or custom app code needs [confirmation](../kernel/confirmation.md) to change it.
- If anyone changes another column of a record after it was marked, the mark returns to its default unless a person explicitly chooses it again while reviewing the changed record.
- Functions can [act only on marked records](../work/function.md#edited-records-and-actions-that-cannot-be-undone).

### Changing the columns

- Column edits go through a [change](../kernel/change.md), which checks every existing record first. A new required column needs a default.
- Removing a column hides its values and keeps them in history.

## Terminal records

The headless server accepts one generated UUID grain, 1 to 31 other columns and a description. Use required strings with `maxLength` up to 4096, required integers with `min` and `max`, required [dates](#dates), or 2 to 32 named string choices with either `required: true` or a default. Only a choice with a default can use `needs_person`. See the [example](../../../packages/work/test/editable-fixture.ts). An administrator publishes the definition. The first save pins its columns and grain. Even an already proposed removal or change cannot activate afterwards.

1. Call `record.describe` with the dataset name. Keep its workspace `revision` for writes. `record.get` takes `dataset` and `record`, returning the active revision and current record. `current.revision` is the revision at the last save.
2. Call `record.create` with `dataset`, `revision` and `fields`. Omit the generated key and protected columns. Use a request key. The receipt gives the record ID and version, not its values.
3. Use `record.update` with the dataset, revision and an `edits` list. Each entry names a different `record`, a record version as `base`, and only the changed `fields`. Up to 20 edits are saved together. A conflicting column, even one changed back, makes the whole batch `stale`. Fetch the current records again. The read shows the latest editor and which version last changed each column. `record.history` shows the editors and values at each version, newest first.
4. Use `record.decide` to set a protected choice. Pass `dataset`, `record`, `revision`, `base` and `fields`. The trusted CLI shows the whole before and after and takes fresh proof. Never delegate this operation. A decision cannot merge with a different edit, in either direction. A later edit resets marks unless the person resubmits them explicitly in a new decision. A no-op saves no version.
5. `record.search` takes the dataset and optional exact field `match`. Results contain current records only, in ID order. Pass the last ID as `after` or the last history version as `before`. Both lists default to 10 records, at most 20.

Grant the exact operation **and** `record.get` on the dataset. A decision additionally needs `record.update` and, with [`unique_when`](#one-marked-record-per-combination), `record.search`. A delegated caller needs both tools. If any column or channel is hidden, withhold the entire dataset, including history and repeat receipts. Any policy on a required operation stops that operation. Pending approval of an edit is not yet supported. A decision is not approval of any later action.

The operational store serializes saves per dataset. Limits: 12 KiB of JSON values per record, 1,000 records and 1,000 new versions per UTC day per dataset. The version keeps attribution and an audit trace, including delegated authority, not the conversation. Do not use private data yet: no deletion, erasure, history retention limit, column migration or automatic warehouse copy. Test `node --test test/records.test.ts` with Docker.

### Restore earlier values

Inspect the latest `record.get` and the earlier version in `record.history`. Use the **active workspace revision**, the **current record version** as `base`, and the earlier version of that same record as `from`:

```sh
pnpm dipper record restore --key undo_1 --input '{"dataset":"notes","record":"RECORD_UUID","revision":"COMMIT","base":4,"from":2}'
```

- Require `record.restore`, `record.history`, `record.update` and `record.get` on the dataset, all unblocked and with nothing hidden. Delegation needs all four tools. A receipt replay requires the same access.
- Never merge a restoration. If another save won, return `stale`. Only ordinary fields can come back. Keep the same generated ID. Do not copy, preserve or infer a decision. If only marks differ, or all values already match, return `unchanged` without a save or a reset. Use `record.decide` for decisions.
- A successful restore writes a new version, with the restoring actor, the usual edit limits and conflict checks, and every mark at its default. The receipt and history include `restored_from`. The earlier versions stay intact. An action bound to the prior version can no longer start a delivery. Restoration cannot undo a request already sent or make an older warehouse copy current.
- Run `node scripts/from-empty.ts` for a first installation, edit and restore. This restores values of a live record. It cannot recover deleted or erased data.

### Dates

`starts: { type: date, required: true }` holds a calendar day, such as a check-in or a deadline. It is not an instant and has no timezone.

- The only accepted form is `YYYY-MM-DD`, from `0001-01-01` to `9999-12-31`. Dipper refuses impossible days such as `2026-02-30`, times, offsets, other spellings and words such as `someday`. It never corrects a value.
- The day is stored, returned and matched as that exact text. `record.search` finds one day, not a range.
- A date is always required. It has no default, bounds or `needs_person`. It conflicts, merges and resets marks like any other column.
- A text column stays text, even if every value looks like a date. After the first save, its type cannot change.
- An action using `acts_on` can take a date column as a [date input](../work/function.md#acting-on-one-reviewed-version). Text and dates never stand in for each other: a mismatch is refused when the definition is published.

### One marked record per combination

`unique_when` stops two current records from holding the same decision for the same values, such as two `ready` bookings of one room on one day. It is optional, and off unless the definition has it.

```yaml
columns:
  booking_id: { type: string, generated: true }
  room: { type: string, required: true, values: [cedar, maple] }
  day: { type: date, required: true }
  status: { type: string, values: [draft, ready], default: draft, needs_person: true }
unique_when: { columns: [room, day], where: { status: ready } }
```

- `columns` lists 1 to 4 different required choice, integer or date columns. Free text, choices with a default, marks and the generated key are refused. `where` names one `needs_person` column and one of its non-default values. There is one rule per dataset and no expressions.
- Only `record.decide` can be refused by the rule, because nothing else can set a mark. Records that are not marked may share values. The refusal is `not_unique`. It saves nothing and does not name the other record or its values.
- That refusal reveals that another record exists. On a dataset with this rule, `record.decide` therefore also requires `record.search`, with no policy on it. Other datasets need no new permission.
- Competing decisions are serialized with every other save to the dataset, so one is saved and the other is refused. Moving a marked record to other values in a new decision is checked the same way.
- An edit that resets the mark frees the combination at once. Another record can then take it, and the edited record needs a new decision.
- The first save pins the rule along with the columns. It cannot be added, changed or removed afterwards, even by an earlier proposal. A dataset first saved without a rule stays without one.

**This constrains current records only.** It is not a reservation and does not make an outside effect happen once. An action already submitted or in flight for one record is not recalled when that record is edited and another takes its place. The rule does not see earlier versions, other datasets, or bookings made in another system. Actions keep their own [overlap](../work/function.md#acting-on-one-reviewed-version) and recheck rules.

### Checking a copy against live saves

Start with a small editable dataset, one integer column and one non-default `needs_person` choice. Use synthetic data. These are reads, not a scheduled sync.

```sh
pnpm dipper record snapshot --input '{"dataset":"plans","measure":"discount","where":{"status":"ready"}}' --effect-limit read
pnpm dipper record total --input '{"dataset":"plans","measure":"discount","where":{"status":"ready"},"connection":"reporting"}' --effect-limit read
```

- Both require the operation itself and `record.get`, `record.search` and `record.history` on the dataset. The same four tools must be in an agent's scope. No partial view or policy on a required operation. The total also needs the person's unblocked `connection.test` grant on the named [connection](connection.md#terminal-checks).
- `record.snapshot` reads all current versions in one statement. It returns each record ID, version, save revision, amount and whether a person's choice matched. This includes amounts on unmarked records. Do not give an agent these tools unless it may see every record and its history. The snapshot ID is the audit trace. The server saves a fixed-size fingerprint of record IDs and version numbers. No amounts or decisions in that fingerprint. A snapshot over the 16 KiB chat tool limit is refused in chat before saving evidence. Use the CLI or narrow the read with `record.search`. The command does not write to a warehouse.
- A test operator copies the projection to one new, isolated Snowflake schema. The warehouse run ID is the snapshot ID. The copy holds no title, region, actor or free text. The host binds this dataset and schema for reads. There is no general writer or sync job.
- `record.total` returns the exact sum as a string, or null if nothing matched. It is an ad hoc calculation. Use [`metric.records`](../bi/metric.md#published-record-sums) for an administrator-published sum over the same copy. Dipper checks the publication, counts, amounts and source identities in one warehouse read. After sign-out it rechecks access, the requested measure and choice, and **every** projected row against the original saved versions. No answer for a missing, fenced, foreign or inconsistent copy. Include `"record":"UUID"` for the matching source reference, if present. Use `record.history` for its original save.
- Generation is the sum of the latest versions. With no deletion or version reuse, every new save increases it. `current` means no new saves since the snapshot. `behind` still returns the published result, its observation time, generation and the live generation. An intervening save during the read gives `stale`, never a new label on the old answer. The total's trace links to the snapshot and publication. It proves what was observed, not what remains visible after the query.
- A dataset with no saves gives `no_records`. At most 1,000 rows. There is no limit yet on retained snapshot manifests or historical versions. Restoring earlier fields advances the generation like any other save. Before adding deletion, erasure or recovery that rewinds live record versions, change the generation rule and reconcile the manifests too.

### Snowflake proof

[The operator proof](../../../packages/data/test/record-proof.ts) uses synthetic snapshots in a fresh transient schema. Only use an isolated test database with no other writers. A staged snapshot has a run ID, generation and observation time. Readers see one complete publication. Each row names a record, version and source revision. Refuse a late snapshot or an older version, even when it comes from a restored source.

Erasing a record removes its rows from every copy, clears affected digests and invalidates affected publications. When the current one is invalid, return no copy until a clean one is published. An erasure marker with the record ID and time must survive the source restore. The warehouse transaction proof checks that the warehouse refuses even a newly saved version with a new decision on that ID. The test workspace still has the live record. Losing the warehouse or restoring it to an earlier point is outside this proof. So are provider retention, including query history, bind values and Time Travel. This is a test of the transaction, not a user erasure procedure. The server does not copy records to Snowflake.

## Not this

Rows loaded from outside or built by a pipeline cannot be edited. To correct them, put the corrections in an editable dataset and let the pipeline apply them.

## Acceptance scenario

Two people open the same plan. One saves a discount of 15, then the other saves 20. The second save is refused and shows 15 and who saved it. Both close the app and reopen it, and both see 15. No agent is involved.

## Open questions

- Should a saved record be able to trigger a routine at once, or only when the warehouse copy updates?
- Can a record hold a file, or only a link to one?
