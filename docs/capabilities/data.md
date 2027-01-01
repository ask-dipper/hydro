# Data

Dipper can safely load and republish small windows of synthetic orders into a disposable Postgres store. General pipelines, authored checks, backfills and governed publication to a real warehouse do not exist yet.

[Evidence scale](README.md#evidence-scale) · [Acceptance cases](acceptance.md)

## Capabilities

| Capability | Level | Evidence and limits | Acceptance gap |
|---|---|---|---|
| [Load whole local days](../concepts/data/pipeline.md#terminal-test-pipeline) | 4 | [Pipeline](../../packages/work/src/pipeline.ts), [loader](../../packages/work/src/load.ts), [CLI test](../../test/build.test.ts). The [roadmap](../../ROADMAP.md) records `pnpm demo:analysis` through the CLI. Simulated shop, test orders only, 1–14 days, at most 1,000 orders per load. | Load full order history into an isolated Snowflake destination through the same operation, with exact counts and totals from an independent source. |
| [Define any pipeline](../concepts/data/pipeline.md#rules) | 1 | The [schema](../../packages/work/src/pipeline.ts) accepts one fixed Shopify step and one output. Bulk ELT and dbt models live in [Dipper](https://github.com/ask-dipper/dipper). A [test](../../test/build-access.test.ts) confirms other steps are refused. | Keep core pipelines/dbt in Dipper; Hydro keeps the publication contract. |
| [Declare a dataset](../concepts/data/dataset.md#shape) | 3 | [Built](../../packages/work/src/pipeline.ts) datasets have fixed columns and grain. [Editable](../../packages/work/src/editable.ts) datasets accept typed fields and are [tested](../../packages/work/test/editable.test.ts). `sensitivity` and external datasets are not accepted. | Publish a built dataset with its own columns, a two-column grain and a `pii` column, then deny that column to a restricted reader. |
| [Enforce grain across days](../concepts/data/publication.md#one-at-a-time) | 3 | [Publisher](../../packages/publication/src/index.ts) and [racing builds test](../../packages/publication/test/publication.test.ts). The same rule passed in an operator [Snowflake proof](../../packages/data/test/publish.ts). `on_repeat: warn` is absent. | Gain a duplicate with `on_repeat: warn` and observe joins stop in the same publication, per [follow-up 21](../architecture/pressure-test-follow-up.md#21-commit-two-valid-partitions-that-violate-grain-together). |
| [Publish all or nothing](../concepts/data/publication.md#all-or-nothing) | 4 | [Crash test](../../test/build-recovery.test.ts) kills the server before commit and re-reads under one run. `pnpm demo:analysis` kept the good version after a bad load. Disposable Postgres shares the run database. | Kill a server build before and after a Snowflake commit. Reconcile to one publication, one checkpoint and one downstream trigger, as in [core 6](../architecture/core-tests.md#6-crash-while-publishing). |
| [Refuse stale results](../concepts/data/publication.md#never-backwards) | 3 | [Late load test](../../test/build.test.ts) keeps 75 after an old read of 70 finishes. Single dataset only: a refused run is not replanned. | Run [core 7](../architecture/core-tests.md#7-let-an-old-backfill-finish-last) with a derived weekly dataset and automatic replanning. |
| [Publish a Snowflake candidate outside the server](../concepts/data/publication.md#snowflake-test-contract) | 3 | The [internal publisher](../../packages/data/src/publication.ts) is not exported. [Tests](../../packages/data/test/publish.test.ts) use a fake driver. The roadmap records a real development-schema proof run by an operator. No server build reaches it. | Run `dataset.build` against a disposable Snowflake schema with separate writer and reader roles, including a lost commit reply. |
| [Server-managed warehouse publication](../concepts/data/publication.md) | 1 | The [operator proof](../../packages/data/test/publish.ts) is separate from the [server load](../../packages/work/src/load.ts). No governed end-to-end path established. | Publish a checked warehouse version through the server, restart between commit and receipt, then see one visible version and one event. |
| [Rebuild daily partitions](../concepts/data/partition.md) | 3 | [Publication tests](../../packages/publication/test/publication.test.ts) leave other days alone, follow clock changes and repair a moved order across both days. Day is the only size. The caller must request both days. | Move an order outside the requested range and have Dipper expand the rebuild itself. Map seven days to one week. |
| [Show coverage and freshness](../concepts/data/partition.md) | 3 | [`dataset.show`](../../packages/work/src/build.ts) names each loaded day's source and a `stale` flag. Upstream staleness and the last failed attempt are not shown per day. | After a failed rebuild, show the day as `fresh` with its failed attempt. Mark a derived day stale when its input changes. |
| [Block bad data with built-in checks](../concepts/data/check.md) | 3 | The [candidate check](../../packages/publication/src/candidate.ts) rejects duplicates, wrong currency, non-test rows and out-of-range rows. [Tested](../../test/build.test.ts) with the old version still readable. Rules are hard-coded. | Offer built-in expectations for a dataset with different columns. Break each rule once and keep the old version and checkpoint. |
| [Author checks, warnings and overrides](../concepts/data/check.md) | 1 | No `check` definition was found in the [workspace schema](../../packages/work/src/definition.ts). dbt tests live in [Dipper](https://github.com/ask-dipper/dipper). | Publish a `not_null` and an SQL check. Show pass, fail and error, a `warn` result, and an override that cannot apply to a second build or a grain failure. |
| [Run a resumable backfill](../concepts/data/backfill.md) | 1 | No parent and child runs, cost preview, pause or failed-only retry were found. A [14-day load](../../packages/work/src/load.ts) is one run and repeats its whole read after a [crash](../../test/build-recovery.test.ts). | Pass the spec's 12-month [scenario](../concepts/data/backfill.md#acceptance-scenario): restart halfway, skip finished days, then rebuild only three days and their dependents. |
| [Fire an update per publication](../concepts/data/publication.md#all-or-nothing) | 1 | No dataset subscription was found in the [routine schema](../../packages/work/src/definition.ts). Routines are manual or a daily query, so loads cannot be scheduled on the server either. | Publish once, restart twice and count exactly one decision per subscriber, per [follow-up 29](../architecture/pressure-test-follow-up.md#29-fire-a-routine-from-its-own-output). |
| [Restrict who sees a build](../concepts/data/pipeline.md#who-can-see-a-build) | 3 | [Access tests](../../test/build-access.test.ts) stop in-flight reads after revocation and withhold counts. Failures expose fixed codes. No artifacts, child runs or sample rows exist to protect yet. | Repeat [follow-up 18](../architecture/pressure-test-follow-up.md#18-read-hidden-rows-from-a-pipeline-log) with custom code that logs a hidden value and an error that quotes one. |
| [Inspect a loaded day](../concepts/data/pipeline.md#inspect-a-loaded-day) | 3 | [`dataset.rows`](../../packages/work/src/dataset-rows.ts) passes [CLI and MCP tests](../../test/dataset-rows.test.ts) for paging, exact amounts and refusal under any restriction. Test orders only. | Return permitted rows and columns to a partly restricted reader, or record a decision to keep refusing. |

## Production bar

Thresholds marked *proposed* are suggestions, not spec.

- **Correct:** for 30 consecutive closed days (*proposed*), order counts and exact totals match an independent source, with zero duplicate grains.
- **Safe to interrupt:** stop the process at every step between read and commit on the real warehouse. Every trial ends with one visible version, no skipped checkpoint and no older total.
- **Recoverable:** the 12-month backfill resumes without repeating a finished day and never blocks routine loads for more than 5 minutes (*proposed*).
- **Isolated:** the serving role cannot write, the writer role is unavailable to the API and agents, and restricted readers see no hidden value in rows, counts, errors or logs.
- **Fresh:** 99% of daily partitions publish within their `expect_every` over 30 days (*proposed*). Every miss is visible without reading logs.

Decisions still needed:

- Retention of replaced rows and whether a bad publication can be rolled back. This is an open question in the [publication spec](../concepts/data/publication.md#open-questions).
- Checkpoint scope, ties and late deletes, as required by [follow-up 22](../architecture/pressure-test-follow-up.md#22-advance-a-checkpoint-past-a-missing-row).
- Compatibility when a column keeps its type but changes meaning, from [follow-up 23](../architecture/pressure-test-follow-up.md#23-serve-yesterdays-calculation-under-todays-definition).
- How dbt tests and models map to Dipper checks, runs and publications. *Proposed:* dbt builds a private candidate and only Dipper publishes it.
- How long a writer waits for a lock left by a lost Snowflake session. The recorded trial waited 304 seconds.

## Verify

These commands use synthetic data. They need Docker with `postgres:18.7` and installed dependencies. They contact no real account.

```sh
node --test packages/publication/test/publication.test.ts
node --test test/build.test.ts test/build-recovery.test.ts test/build-access.test.ts test/dataset-rows.test.ts
node --test packages/data/test/publish.test.ts
```

Expect exit code 0 and no failures. The first two start disposable Postgres databases and, for the second, a local server. The third uses a fake Snowflake driver.

`pnpm demo:analysis` also needs `cubejs/cube:v1.8.50`. Expect $70 against $100 for web, then $77 after a correction and after a rejected load. Do not run `packages/data/test/publish.ts` as a routine check. It needs a real development warehouse.
