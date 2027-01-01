---
concept: partition
area: data
status: draft
summary: "One independently rebuildable slice of a dataset, usually a period of time."
---

# Partition

One independently rebuildable slice of a dataset, usually a period of time.

## Rules

- Start with whole datasets. When incremental rebuilds are needed, support time partitions with stable keys such as `2026-03-14`. Defer custom keys such as store or region.
- Time partitions state their timezone. A day is a business day in that timezone, so it may last 23 or 25 hours.
- Each partition is `missing`, `fresh` or `stale`, based on its last [publication](publication.md).
- The last attempt is tracked separately. A partition can be `fresh` even though its latest rebuild failed.
- Rebuilding one partition leaves the others alone.
- Different partition sizes need an explicit mapping. A weekly partition, for example, depends on seven daily ones.
- A [dataset](dataset.md) without partitions is rebuilt as a whole.
- Partitions describe rebuilding. Physical file layout is a separate choice.

## Open questions

None for now.
