---
concept: dataset
area: data
status: draft
summary: "A named table of any kind, with a declared grain and known columns."
---

# Dataset

A named table of any kind, with a declared grain and known columns.

## Shape

```yaml
kind: dataset
name: orders
description: One row for each order placed.
grain: [order_id]
produced_by: function/build_orders
time: ordered_at
columns:
  order_id: { type: string }
  customer_id: { type: string }
  ordered_at: { type: timestamp }
  channel: { type: string }
  customer_email: { type: string, sensitivity: pii }
  net_amount: { type: decimal }
freshness:
  expect_every: 24h
```

## Where rows come from

| Kind | Rows come from |
|---|---|
| Built | One [pipeline](pipeline.md), named in `produced_by` |
| [Editable](editable-dataset.md) | People and functions, one record at a time |
| External | Another system. The platform only reads it |

## Rules

- A dataset describes rows and columns. Its metrics, dimensions and joins belong to its [cube](../bi/cube.md).
- The grain says what one row represents. Its columns identify a row uniquely.
- The grain is checked across the whole dataset as part of every [publication](publication.md#one-at-a-time). A repeat blocks it, unless the dataset sets `on_repeat: warn`.
- An external dataset is checked the first time something joins to it, then on a schedule.
- While a dataset has repeated rows, it can still be queried. [Joins](../bi/cube.md#joins) to it are refused, because they would double count.
- Readers see complete published data, never a half-finished write.
- Lineage comes from producers and references. Nobody maintains it by hand.
- A dataset is stale when it misses its freshness expectation or an upstream update has not reached it.
- Sensitive columns are marked here. [Policy](../kernel/policy.md) hides them, with exceptions for those who need them. Neither spreads to [copies](../kernel/policy.md#copies) by itself.
- Removing or changing a column requires a [change](../kernel/change.md) that shows what depends on it.

## Row identity

- A row is identified within its dataset by the full grain. If two stores both have order 1042, use `[store_id, order_id]`. The order number alone cannot identify a target for a [function](../work/function.md#row-inputs).
- A [pipeline](pipeline.md) decides which source rows represent the same business thing and supplies a stable key for the combined dataset. The platform never infers a match from similar names or email addresses.
- A grain guarantees uniqueness within a publication, not continuity across publications. For rows used as action targets, the producer must not reuse a key for a different thing. Merges and deletions do not redirect historical references. A run keeps its original key even when the row disappears.
- Use [cube joins](../bi/cube.md#joins) for relationships and typed function inputs for related work. Neither needs a second declaration on the dataset.

## Open questions

- Are uploaded files and one-off query results datasets, or something temporary until saved?
