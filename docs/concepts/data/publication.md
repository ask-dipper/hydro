---
concept: publication
area: data
status: draft
summary: "One complete new version of some or all of a dataset, and the record of what it was built from."
---

# Publication

One complete new version of some or all of a dataset, and the record of what it was built from.

## Shape

```yaml
address: publication/7qd2
dataset: dataset/weekly_sales
partitions: [2026-W11]
replaces: [publication/6cc0]
built_from: [publication/5ab1, publication/5ab2]
run: run/8f2k
commit: 4e1c09a
checkpoint: null
```

`checkpoint` is where the next incremental load starts. It is set when data comes from an outside system.

## Rules

### All or nothing

- The rows and their publication record are saved in one warehouse transaction. Neither exists without the other.
- The warehouse says what was published. After a crash, the platform reads publication records and catches up its [partition](partition.md) states and triggers.
- An incremental load continues from the checkpoint of the last publication, never from the last attempt.
- A failed build publishes nothing. The old rows and checkpoint stay as they were.
- Each publication fires a dataset update once, however many times the server restarts.

### One at a time

- Builds run side by side, but each dataset accepts one publication at a time. The last step takes the dataset's turn, checks and saves, so it stays short.
- The [grain](dataset.md) is checked during that turn, against everything already published. Two builds for different days cannot each add the same order.
- If a row moved to a partition outside the build, the build is refused and planned again with both partitions.
- If a dataset with `on_repeat: warn` gains a repeat, joins to it stop in the same step that publishes it.

### Never backwards

- Just before publishing, the build confirms that the version it `replaces` is still the current one. If not, it is refused and the work is planned again.
- A build made from an older input than the current version used is also refused.
- If an input changed during the build but the output did not, the result is published and marked `stale`.
- A build whose columns no longer match the published [dataset](dataset.md) definition is refused.

### Use

- Query results name the publications they read, so any number can be traced and compared.
- Publication records are kept after their rows are replaced.

### Disposable test contract

The [local publication test](../../../packages/publication/test/publication.test.ts) uses synthetic orders in disposable Postgres. This is a way to exercise the contract without credentials, not a supported second warehouse.

- Pin the current publication before reading the source. Read 1–14 complete local days, including empty ones. Publish their replacement, the per-day source checkpoint and the new publication in one transaction under a dataset lock. The checkpoint is the start of the successful read, not the timestamp of the last order. A restart reads whole days again, never just records after a timestamp.
- The publication ID identifies the whole snapshot. Each day points to the publication that loaded it. Missing coverage is different from a loaded day with no sales. A previous snapshot stays immutable. This test implementation copies unchanged rows to each snapshot and retains all snapshots.
- Reject a stale base, an older source observation or an older version of an individual order. A change of producer or account starts with no inherited coverage. The caller must check the currently authorized producer again before publishing.
- No implicit deletion: a missing prior order or a move across the boundary blocks the build. Reload both days together. Permanent deletions and moves wider than the maximum reload interval require a new full generation. No override or warning-only grain check is supported.
- A paginated read does not prove that the source stood still. An order that moves between the first two loads of adjacent days can escape both reads. Load related days together and refresh recent days.

### Snowflake test contract

The [cross-session proof](../../../packages/data/test/publish.ts) writes synthetic orders in a new transient schema on a verified development database. It is an operator test, not a product write path. Use one transaction per build. Take the dataset's turn **before** reading the current pointer and checking the planned replacement, grain and checkpoint. Change the pointer last. Every reader obtains pointer and totals in one statement.

After a lost answer, retire the session. Do not send a rollback that could overtake a lost write. A new session must check the run and build digest before repeating a publication. Sign-out can leave a lock behind. Readers still see the last complete version, but another build may have to wait. Neither a wall-clock timeout nor a successful sign-out is evidence that a write committed or a lock was released.

## Acceptance scenario

A backfill reads Monday's orders, and the week totals 70. A routine then corrects Monday and publishes the week as 75. When the backfill's weekly build finishes, it is refused and the total stays 75.

A second scenario: two builds for different days both contain order 1042. Whichever publishes first succeeds. The other is refused and names the repeated order.

## Open questions

- Are old rows kept so that a bad publication can be undone quickly?
