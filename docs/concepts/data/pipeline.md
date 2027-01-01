---
concept: pipeline
area: data
status: draft
summary: "A function that produces one or more datasets."
---

# Pipeline

A function that produces one or more datasets.

## Shape

```yaml
kind: function
name: build_orders
effect: write
inputs: [dataset/raw_shopify_orders]
outputs: [dataset/orders]
partition: { by: day }
steps:
  - id: build
    operation: dataset.build
    with: { model: ./orders.sql }
```

## Rules

- A pipeline is not a separate kind. Declaring `outputs` makes a [function](../work/function.md) a pipeline, so it already has runs, routines, permissions and logs.
- `inputs` and `outputs` name [datasets](dataset.md) and form the dependency graph. Cycles are invalid.
- Reads and writes outside the declared datasets are refused, because lineage and rebuilds would be silently wrong. A draft offers to add what is missing.
- Rerunning with the same inputs replaces data and never duplicates it.
- Output becomes visible as a [publication](publication.md), only after blocking [checks](check.md) pass. Initially accept one output dataset per pipeline. Reject multiple outputs at validation rather than risk partial publication. Compose separate pipelines through declared inputs.
- A dataset accepts [one publication at a time](publication.md#one-at-a-time), and an older build never replaces a newer one.
- If a corrected row moves to another [partition](partition.md), both are rebuilt and published together.
- One request can build a dataset, everything upstream, everything downstream, or only what is stale.

## Raw ingestion

Bulk raw ELT ingestion belongs in [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md). Hydro keeps only the publication contract and operational connectors needed for governed actions and editable records.

## Terminal test pipeline

The supported source step is `{id: read, operation: shopify.orders, connection: orders_source}`. One `write` function names one output, partitioned by local day. The [test workspace](../../../test/support/builds.ts) fixes the grain, columns, currency, processing time and reporting timezone. Publishing the function or its data contract requires an administrator. Workspaces cannot supply SQL, a request or a credential.

1. Inspect the function with `function.show`. Use `dataset.preview` with `{function, from, until}` to see the exact half-open interval, account and reviews. It sends nothing. Request `dataset.build` with the same input and a request key. A repeat retrieves the same run. A fresh key plans a replacement against the latest publication. Generic `run.rerun` is not a build operation.
2. Require `run.start` on the function, `shopify.orders` on the connection and `dataset.build` on the output. All three policies apply. A delegated build needs one-time confirmation, then any independent approvals. Check current authority before reading, between pages and again under the lock that publishes. Cancellation prevents publication even if the last page is in flight.
3. The host must explicitly enable `DIPPER_TEST_PUBLICATIONS=1` on a disposable installation. The [reader](connector.md#shopify-test-stream) checks development status, timezone and currency first. Request 1–14 completed days within its 14 × 24 hour cap. Read every page twice in two passes. Refuse a changed result, including timestamps. Neither pass is a source snapshot. Only test orders can enter the [disposable store](publication.md#disposable-test-contract).
4. Read `run.show` for the result, `audit.list` for the decisions and `dataset.show` for the current publication and up to 60 most recent loaded days. Each day names its source run, revision, observation time, row count and freshness against `expect_every` (1–168 hours). This last operation requires `dataset.inspect` and no row or column restriction. It exposes counts, not orders.
5. A crash or lost local database connection can repeat a whole read, up to three attempts. The snapshot, checkpoints, successful run and audit commit together. A failed source read or blocking check stops this build. Review the code before submitting a fresh one. No downstream triggers, automatic backfills or cross-system commit in this subset.

## Inspect a loaded day

Use `dataset.show` to find the publication. Pass it with the reporting day to `pnpm dipper dataset rows --input '{"dataset":"orders","publication":"UUID","day":"2026-03-07"}' --effect-limit read`. This operation never calls the shop. It returns unfiltered **test** orders, including cancellations. This is a dataset read, not a governed metric. Amounts are exact decimal strings. Each page identifies the snapshot and the day’s own source publication, run, revision, observation time and freshness.

- Order by ID as text. Copy `next` to `after` to continue until `next` is null. The default and maximum `limit` are 25. A loaded empty day returns zero rows. Missing coverage returns `not_loaded`.
- At the start of each read, require the supplied publication to be the current one for this producer and account. Read that immutable snapshot even if a build finishes before the page returns. If the next page returns `stale`, discard the partial result and start again. Do not combine pages from different versions.
- Even an administrator needs an explicit group grant for `dataset.rows` on that dataset. Also require `dataset.inspect`, `dataset.query` and access to `shopify.orders` on the source connection. An agent needs both `dataset.show` and `dataset.rows` in its tools and delegated scope. Grant these only when the model or client can receive individual order details.
- Refuse the page if **any** column or channel is hidden, or a policy guards any of the four permissions or `dataset.show`. Both `dataset.show` and `dataset.inspect` policies now block the counts-only operation as well. A read cannot satisfy an approval requirement. Recheck on every page. Audit the read under its own trace, without putting the values or the page read on the build's timeline.

## Who can see a build

A build reads its inputs in full, even when the person who started it may not. Permission to start a build is therefore separate from permission to see inside it.

- Anyone who may start or watch a build sees its status, timing, cost and which checks passed. Withhold row counts if any rows or columns are hidden, even in old runs. The test loader returns only fixed outcome codes, never the failing value.
- Logs, error details, step outputs and sample rows need access to every input with nothing hidden, at the moment of reading.
- Everyone else sees a short error code and whom to ask.
- This also covers child runs, saved files and the run as printed by the CLI.

## Open questions

None for now.
