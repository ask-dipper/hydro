---
concept: query
area: bi
status: draft
summary: "A reusable question about data, independent of its presentation and results."
---

# Query

A reusable question about data, independent of its presentation and results.

## Shape

```yaml
kind: query
name: monthly_revenue_by_channel
metrics: [orders.net_revenue]
dimensions: [orders.channel]
time:
  dimension: orders.ordered_at
  granularity: month
  range: last_12_months
```

A saved raw query instead points to its SQL file:

```yaml
kind: query
name: inspect_imports
raw: ./inspect_imports.sql
```

## Rules

- "Yesterday" is the previous calendar day in the reporting timezone, from its first instant up to but not including the first instant of the next day. Compare it with the same weekday seven local dates earlier, not a fixed number of elapsed hours. Refuse missing local dates.
- A governed query combines published [metrics](metric.md), dimensions, filters and time settings. It does not redefine a measure or materialize a dataset. Resolve relative dates when executing and record the actual interval with the result.
- A [raw query](../data/raw-query.md) keeps its ungoverned label and requires explicit permission on every execution. Saving, embedding or endorsing it cannot turn it into a governed query.
- Inline questions need no permanent address. Saving deliberately creates a draft [definition](../kernel/definition.md). Review the logic, including filter values, before sharing. Never include credentials, private conversation history or result rows in the definition.
- A [component](../app/component.md), app or function can reference the same published query. Check access to the query and its underlying sources as the current principal. A scheduled report runs as its authorized principal, never implicitly as the query author.
- [Linking, copying and capturing results](../app/exploration.md#saving-and-sharing) are different choices. A saved query alone does not preserve yesterday's answer.

## Terminal comparison

**Removed from Hydro.** Saved queries and metric queries belong in [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md). Hydro no longer has `query list`, `metric query`, `query run`, `app run`, `query explain` or `query.propose`. The rest of this section records the contract they met. Hydro's remaining comparison is the ungoverned [`warehouse compare`](../data/connection.md#external-order-comparison).

Start with `dipper query list`. It lists definitions you can run, not results. On the [test installation](../data/pipeline.md#terminal-test-pipeline), compare `orders.subtotal` for yesterday and seven local days earlier:

```sh
dipper metric query --input '{"metric":"orders.subtotal","channel":"web"}'
dipper query run --input '{"query":"sales"}'
dipper app run --input '{"app":"daily"}'
```

The channel is optional.

- Read both days from one compatible [publication](../data/publication.md#disposable-test-contract). Return the workspace revision, exact dates, interval boundaries, timezone, currency, metric definition, filter, partial visibility and each day's source run, revision, observation time and freshness. Record the question and publication with the trace, not the amounts. Discard a result if access, publication, relative day or freshness changes during the read.
- Before disclosing a subtotal or using it for a scheduled decision, compare each Cube total at full precision with an independent sum over the immutable test publication. Apply cancellation, explicit channel and every hidden channel before summing. The two checks have the same day boundaries. Record `reconciled` with the trace when there was at least one loaded day and every loaded day matched. Older traces remain unchecked. A mismatch, including an omitted nonzero group, means `unavailable`. Never substitute the independent value, save the answer or start a notification. This checks one measure and the rows in this installation. It cannot detect orders the shop omitted.
- No matching rows on a loaded day means zero. No coverage means unknown. Show stale totals as stale. Compare only if both days are fresh. The previous day's age is measured from its own observation, not from the last successful build. Refresh **both** dates before comparing, for example by reloading the last eight complete days to pick up corrections and returns.
- Subtract the earlier total from yesterday's. With a positive baseline, show percentage change rounded to two decimal places, ties away from zero. Decide a drop of **more than** 20% using the unrounded amounts. Otherwise omit the percentage and threshold judgment.

### Trace an answer

Use the trace at the top of a successful `metric.query`, `query.run` or `app.run` reply:

```sh
dipper query explain --input '{"trace":"00000000-0000-0000-0000-000000000000"}' --effect-limit read
```

- Return the question, its definition and scope, original status and reading time, both reporting intervals and the original publication. Follow each day's `source` and `run` separately. A correction may have replaced one day and carried the other forward. A missing day has no source. `snapshot` says whether this was the current publication when checked, one since replaced or no publication at all. A current snapshot can still be stale.
- `reconciled` means the read checked the available totals against the loaded orders. It is false if there were no loaded days or the answer predates the check. Never return the original amounts, hidden channels, counts or order IDs here. Don't call Cube or the shop again.
- Require `query.explain` on `metric/orders.subtotal` as well as every permission used by the original question, the same workspace revision and the same person, agent and outside grant. A delegated client also needs the original operation in its scope. A trace on its own grants nothing. Read the inputs with `run.show` only if permitted. A new workspace version requires a new question.

### Save the question just asked

Call `query.propose` with the **trace of your successful `metric.query` reply** and a new query name. A request can include an app name and a daily test schedule. For example:

```json
{
  "trace": "00000000-0000-0000-0000-000000000000",
  "query": "sales",
  "app": "daily",
  "daily": {
    "routine": "watch_sales",
    "service": "monitor",
    "notification": "notify_drop",
    "hour": 8,
    "minute": 0,
    "drop_over_percent": 20
  }
}
```

- Use the same person, agent and outside grant that asked. A trace is not transferable. Check current metric access again. A new request after a workspace change must start from a new read.
- Require `query.propose` on `workspace/current` and permission to propose a change. Delegating the narrower tool does not delegate arbitrary edits. The agent also needs `metric.query`. This creates new names only. The grant lets the proposer check availability in the shared query, app and routine namespaces, not inspect existing definitions.
- A schedule also needs `query.propose` on both the named notification function and service. The function must be within any agent's tool scope. This does not grant execution or authority to act as the service.
- Carry the explicit channel and relative dates, not the totals, hidden row rules or the days that happened to be read. A service may see different rows. Review its scope before enabling.
- Inspect `change.show`. The draft links the question and proposal traces. Use the ordinary [publication process](../kernel/change.md#terminal-workflow). Neither asking nor publishing turns on a [scheduled comparison](../work/routine.md#scheduled-comparison-on-a-test-installation).

## Open questions

- Should a saved query declare typed parameters that callers can supply at execution time?
