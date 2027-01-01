---
concept: backfill
area: data
status: draft
summary: "A request to rebuild a chosen range of partitions."
---

# Backfill

A request to rebuild a chosen range of partitions.

## Rules

- A backfill is a parent [run](../work/run.md) with one child run per pipeline [partition](partition.md). If a row moves between partitions, one child rebuilds them together, even if one is outside the requested range.
- Before it starts, it shows which partitions will run, what is downstream, and an estimated cost where one is available.
- It uses one Git commit throughout.
- If newer data was published while it ran, its older result is [refused](publication.md#never-backwards) and that part is planned again.
- It respects connection and warehouse limits, and leaves room for routine work.
- One failed partition does not stop unrelated partitions. Anything that depends on it waits.
- It can be paused, resumed and canceled. Finished partitions are not repeated.
- Retrying can select only the failed partitions and whatever depends on them.

## Acceptance scenario

Backfill 12 months of daily data through an API load, three SQL models and a check. Stop the server halfway, restart it, and let it finish. Then rebuild three days: only those days and their dependents run.
