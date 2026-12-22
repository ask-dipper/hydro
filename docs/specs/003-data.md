# Connect, query, sync, model

**Status:** draft. Setup, listing and [direct and saved queries](../../examples/README.md#query-a-simulated-store) are available for simulated stores and [experimental read-only Shopify access](../../connectors/shopify/README.md). [Saved query inputs](../../examples/README.md#suggest-a-reorder) work for routines. [Local snapshots](../../examples/README.md#keep-a-copy) are available for files and simulated stores. [Dated refreshes and backfills](../../examples/README.md#fill-in-earlier-days) work with simulated sales. [SQL models](../models.md) run on demand over file, query and sync inputs. Trusted [Python models](../models.md#use-python-for-a-local-report) can produce local reports over files and retained versions.

## Problem

A shop owner wants to ask how many units sold last week without setting up a warehouse. A month later, two teams need to agree on what counts as a sale. At year end, they need to reproduce the numbers they used in January, even if the shop has since corrected them.

Those are three different needs. Saving a query shares a definition. Keeping its inputs preserves evidence. Modelling lets other work build on the definition. A business should be able to start with any infrastructure it already has and add only what's missing.

## Behaviour

### Four capabilities, not four required steps

| Capability | Shop | Meeting notes |
|---|---|---|
| **Connect** | Authorize a store for read access | Authorize selected Notion pages |
| **Query** | Fetch sales for a period | Find last week's meeting notes |
| **Sync** | Keep sales history, including corrections | Keep permitted document revisions |
| **Model** | Define net units sold by variant | Extract commitments with an owner, due date and source passage |

The same choices apply to a database, warehouse or lake. A business with an existing sales model can query it in place. Another can use Dipper's built-in pipelines and local storage. A third can have Dipper sync into its own warehouse and use its existing transformation tools there. None has to maintain a second copy just to use a routine.

The following commands illustrate the proposed CLI. Names refer to definitions in the workspace, not to built-in business concepts.

### Connect once, query directly

```sh
dipper connect shopify
dipper query shopify --file sales.graphql --from 2026-05-01 --to 2026-05-08
```

Run a read-only request using the connection's own query language where supported. The example covers May 1 through May 7: start inclusive, end exclusive, in the store's time zone. The query declares how the parameters bind. A current stock reading must be labelled with its observation time, not presented as historical stock.

Return results to the caller without creating a dataset, cache or sync job. A caller can explicitly redirect output. Dipper must not put result rows, document contents, secrets or raw query parameters in its logs or state. A routine that proposes a change still records the proposal and its explanation under the [routine rules](001-routines.md). Tell the user that distinction before they use sensitive data in a proposal.

Reject writes, unsupported operations and access outside the connection's permissions before execution. If the connector cannot guarantee a read-only operation, refuse it. A failed page fails the query. Never silently substitute cached data or pass partial results to a routine.

### Share the question before storing the answers

```sh
dipper query weekly-sales --from 2026-05-01 --to 2026-05-08
```

Save `queries/weekly-sales.yaml` with `connection: shopify` and `file: sales.graphql`. The adjacent GraphQL document declares the parameters and selects the result fields. Dates use the source's time zone. Commit the definition to Git. People, AI tools and routines can use the same named query. A routine names the definition directly; it does not need to run a CLI subprocess or receive a token.

Show the definition revision, source account, effective period and read time with the result. Identify local edits even if they have not been committed. A rerun against live data can legitimately differ. If a return is recorded tomorrow, yesterday's query definition can be identical and its answer different.

### Sync when history matters

**Available now:** a full refresh of a selected list from a workspace JSON file or a simulated saved query. The definition requires a local destination and a unique key. An explicit empty list replaces every record by default. Add [`fields` and `require_rows`](../../examples/README.md#keep-a-copy) to limit the saved fields, check their types and reject empty inputs. Only selected fields reach storage. The exact selection and types are part of the version's identity. A new selection needs a new sync name. Enforce `require_rows` on each incoming batch before merging dates and when reading saved versions, including for a routine, model or approval. A missing list, repeated key, failed query or unreadable source fails the refresh. Dipper records the attempt once it has valid settings and the lock for that sync. The data versions and attempt records are separate, published together. A lost process leaves an unfinished attempt, marked interrupted on the next refresh.

`dipper syncs` compares the last attempt with the last success. `dipper syncs sales` lists the attempts. [`dipper data sales --compare 1 2`](../../examples/README.md#compare-two-versions) matches two retained versions by key under the same access rules. Show only counts, dates and version details unless `--values` is given. `dipper data sales --version 1` rechecks source access and the current definition before returning that exact version. Without a version the last attempt must have succeeded. Live services are excluded: the current local store can't enforce a remote permission change. See [the example](../../examples/README.md#keep-a-copy) for retention, storage and limits.

**Routine inputs:** [pin an exact version](../../examples/README.md#replay-a-version) or ask for `version: latest` with a `max_age`. A pinned version stays pinned through later refreshes. The newest version must come from the most recent attempt. Never use an older success after a failed or unfinished refresh unless its number was requested. For a required maximum age, check the oldest contributing read, including empty periods. Recheck access and the exact stored answer before approval. For `require_rows`, retain the original batch size with each part of dated coverage. A later refresh may split an earlier read. Its remaining portion can be empty if the original read was nonempty. An empty or unrecorded batch must be replaced before reading or extending a version under this rule. Confirm retention, age and version selection in the same transaction that records the decision.

**Dated refreshes:** `date_field` selects a connector-supported date and must be in the key. Use a saved query with `last_complete_days` for the regular refresh. The explicit dates below override that period for one run. Dipper replaces all rows for those complete source days, including corrections and deletions. It keeps the rest and records each range's original observation time. A gap, change in source time zone or date outside the requested range stops publication. Current readings like stock can't be backfilled. This is a window refresh, not a change feed: refresh an older period to pick up a later correction there.

**Target behaviour across connectors:**

```sh
dipper sync sales
dipper sync sales --from 2026-01-01 --to 2026-05-01
```

A definition in `syncs/` names the source, selection, destination and retention policy. The first command refreshes it. The second fills a historical range without disturbing newer data. Report what history the source can actually supply. A backfill today cannot recreate January's view of the world unless the source kept it.

- Provide built-in pipelines for initial loads, incremental updates, backfills, corrections, deletions and quality checks. Reuse existing pipeline work where it can ship with Dipper. Report unsupported history or change tracking explicitly.
- Start locally in `.dipper/data/<connection>/<sync>/`, excluded from Git. Keep the last 30 complete versions per sync by default. A version is a successful refresh, not a day. Show the retention policy before the first sync. Businesses can choose longer retention or a warehouse or lake they control.
- Publish only complete, validated results. Retries and overlapping ranges must not duplicate records. A failed run neither advances progress nor removes a good version. Show the last attempt separately from the last success. Record every attempt independently of data retention.
- Keep the source identity, coverage, observation time and version with each result. A routine may request a particular retained version. If it has expired, say so. Never substitute the latest version.

### Model once, reuse across routines

**Available now:** [read-only SQL calculations](../models.md) over one or more named inputs, including [other models](../models.md#build-on-a-calculation). A shared source or calculation is read once within a run. List and check definitions with `dipper models`. Each calculation declares fields and types, a unique result key and optional nonempty checks. Only selected fields enter the calculation. Invalid SQL is refused before reading data. A calculation never returns partial results, persists the answer or silently reruns a sync. [Routines can use a model](../models.md#feed-a-routine). At approval, recompute the result and verify every contributing input, including stored versions and age limits. Changed selected values matter even when the result happens to be the same.

[Python reports](../models.md#use-python-for-a-local-report) use the same input and result contracts. Require `--allow-python` for each run, including if an earlier model uses Python. Mark those steps in the report and include the code in the revision. No Python execution while listing, suggesting or approving through a model. Restrict those calculations to files and retained versions. Local Python is trusted code running as the user, with no sandbox. Never give it credentials.

[Published SQLite views](../../connectors/sqlite/README.md) are the first externally maintained input. A connection names the permitted views and fields. Direct reads and saved queries use the same access checks. The [café example](../../examples/README.md#use-a-report-you-already-have) runs an equivalent report without a sync. Read time is distinct from the unknown source refresh time. Hosted warehouses are still to come.

The [builder's site notes](../../examples/README.md#find-actions-in-meeting-notes) show the local document case. An unchecked box yields an unconfirmed action with page, revision, line and exact passage. Missing names and dates are null. This example uses one file per page. A missing source blocks access to its saved version and derived report through the CLI. This is a local check, not remote revocation or deletion of the copy.

**Target behaviour across sources:**

```sh
dipper model net-units
dipper model commitments --allow-python
```

A definition in `models/` gives a result a shared meaning, named inputs, expected fields and checks. It can run over a live query, a synced version, an existing external dataset or another model. Compute on demand by default. Persisting the output is an explicit choice.

For example, `net-units` subtracts physical returns from fulfilled units. Both a reorder routine and a weekly report use that definition. If the business already maintains it in a warehouse, reference that model rather than rewriting it. Report the external version when available and say when it is unknown.

`commitments` turns meeting notes into proposed commitments. Each result links to the source page, revision and passage. An unstated owner stays unknown. Distinguish extracted claims from confirmed facts. If AI is used, identify the model and instructions revision. A generated interpretation never grants permission to act.

### What depends on a definition

[`dipper validate --uses models/days-left.yaml`](../../examples/README.md#see-what-uses-a-file) lists the current workspace definitions that depend on a file. Validate the whole workspace first. Follow declared sources, saved query documents, syncs, model code and inputs, routine inputs and destinations, shared limits and item notes. Show each definition once with its reasons, including branches that join again. Declaring notes on a connection does not pass those notes to its read-only users.

Use workspace-relative paths. Include other names for the same file, using file identity within the workspace. If a link can't be verified, fail without a partial list. An absent published database can have declared users. Unknown paths fail rather than implying the file is safe to change. This check doesn't inspect routine scripts, open results, read past decisions, verify access or contact a service.

### Combine sources responsibly

A routine investigating a sales decline can use warehouse sales, live Shopify stock and synced meeting notes together. Show which inputs were live, when each was observed, the definitions used and which versions can be replayed. Never imply that all sources describe one instant. If required freshness, coverage or access cannot be established, stop and name the affected input.

Access to a saved definition does not confer access to its data. Enforce permissions on reads, sync destinations and derived results. A revoked document must not remain readable through a cached copy, an extract or a source quotation. Where permissions cannot be enforced, do not sync or serve that content.

## Not included

- Requiring a Dipper-managed warehouse, rewriting existing pipelines or forcing all connectors to support the same query language.
- Shipping all four capabilities in the first Shopify release. [The connector spec](002-connectors.md) defines that first slice.
- Granting write access to a source through a query, sync or model. A sync may write only to its declared, authorized destination.

## Done when

1. A direct period query and a saved equivalent return the same fixture data. Neither leaves result data in the workspace, state or logs. A write request and a failed second page produce no usable result.
2. Two routines use the same saved definition. Editing it changes the reported revision for both. Correcting a source record changes a live result without changing the definition revision.
3. With unchanged inputs, a retry and overlapping backfill give the same totals. Corrections and deletions appear once. After 31 successful local refreshes and one failure, 30 versions and 32 attempt records remain. The last good version is unchanged by the failure.
4. A routine can replay a retained version after live data changes. An expired version or stale required input produces an explicit error.
5. Run the same report against a local model and an equivalent external warehouse view. The external path creates no local dataset and runs no sync.
6. A meeting-note fixture produces a commitment with a source passage and no invented owner. Revoking page access prevents retrieval through both the synced notes and derived model.
7. A mixed-source routine identifies every source and observation time. Missing access to one required input prevents a proposal.
