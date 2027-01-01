---
concept: routine
area: work
status: draft
summary: "A standing instruction to run a function when a trigger fires."
---

# Routine

A standing instruction to run a function when a trigger fires.

## Shape

```yaml
kind: routine
name: morning_orders_load
function: load_shopify_orders
trigger:
  schedule: "0 6 * * *"
  timezone: America/Denver
run_as: service/nightly_loads
overlap: skip
missed: latest
```

## Authorized versions

Editing a function also edits what a service does with it. So a routine runs only a version authorized by someone who may act as its `run_as`.

- The version covers everything the work depends on: the function, its child functions, code, connectors, environment and the outside accounts it reaches.
- Publishing a [change](../kernel/change.md) lists every routine it affects. If the publisher may act as `run_as`, publishing authorizes the new version.
- Otherwise the routine keeps running the last authorized version, and shows that an update is waiting.
- Any edit counts, including one that changes only code. Agents cannot authorize.
- Policies and access are always current, whichever version runs.
- If a [connection](../data/connection.md) is pointed at another account, routines using it pause until someone authorizes the new account.
- If the old version can no longer run, the routine pauses and tells its owner.

### Terminal workflow

The first supported trigger is `trigger: {manual: true}`, with `run_as: service/<name>` and `overlap: allow`. Call `routine.run` with the routine name, typed function input and a retry key. The caller needs `routine.run` on that routine. The service needs its own access to the function and its connector action. The caller's access cannot replace it. Reviewers must be different from the manual initiator.

Use `routine.list` to check the authorized revision and status. The installer pins the initial function and connection. The publication prompt shows service work the publisher is about to authorize. An ordinary edit without `service.act` leaves the function at its authorized version and shows `update_waiting`. A later unrelated edit by an administrator cannot adopt that change. To adopt it deliberately, call `routine.authorize` with the routine name, review the actual function and account and give fresh proof. Missing dependencies or lost permissions pause new starts.

Allowing two runs to start together does not allow two overlapping outside actions. A later run with no person to ask stops at `needs_review` without sending. Inspect the earlier actions with `run.show`. Start a personal request for separate confirmation if another outside action really is needed.

## Daily clock

For the daily subset, use `M H * * *` in a named timezone. A local time skipped by a clock change does not fire that day. At a repeated time only the first occurrence fires. A routine's local date identifies the occurrence, even if the server restarts between the two readings of the clock. This [calendar rule](../../../packages/calendar/test/calendar.test.ts) is independent of whether a trigger is enabled.

### Scheduled comparison on a test installation

**Removed from Hydro.** Scheduled metric comparisons moved to [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md), along with `routine.enable`, `routine.pause` and `routine.history`. Hydro accepts only manual triggers today, through `routine.list`, `routine.authorize` and `routine.run`. This section records the contract the removed version met.

```yaml
kind: routine
name: watch_sales
function: notify_drop
trigger: {schedule: "0 8 * * *", timezone: America/Denver}
run_as: service/monitor
when: {query: query/sales, drop_over_percent: 20}
overlap: skip
missed: latest
```

This subset evaluates one [saved question](../bi/query.md) in the dataset's timezone. It is a daily comparison, not a subscription to threshold crossings. A second day with a drop is a separate decision. No publication, delivery, refresh or run outcome can trigger another check.

1. Installing or publishing leaves the schedule **paused**, even for an administrator. Inspect `routine.list`. A person with `service.act`, routine read and unrestricted query access enables it with `routine.enable` and fresh proof. The review shows the schedule, service, actual query, row scope, source, function, receiver and approval groups. The service needs its own `routine.run`, query, metric, dataset, function and action permissions. The host must provide the test readers and a loopback test receiver.
2. Start strictly after the decision. The server records one occurrence per routine and local date. On catch-up only the latest due occurrence can fire. Older dates say `missed`. Queued, waiting, running or uncertain deliveries cause `overlap`. An overlap that definitely sent nothing does not silence tomorrow's check.
3. Use the tick's reporting day, not the time of recovery. Compare only two fresh days with a positive baseline. A drop of exactly 20% is not enough. Compare before rounding. Use the current publication. After a crash or a concurrent change, discard unfinished reads and try again, up to three attempts in all. A failed read, stale day, missing day or absent baseline cannot request a send.
4. Record the comparison, verdict and any delivery request together. Only `requested` creates a run. The `test.notify` action sends just the routine name and yesterday's reporting date. Both are overlap keys. The notification itself reveals a drop, so use only a trusted test destination. Usual approvals and uncertain delivery rules apply.
5. Use `routine.history` with the routine name for up to 30 occurrences under the current binding. It includes totals, scope, source build IDs, trace and any run ID. Read it only with routine and query access covering the service's visible rows. Delegating this operation grants access to those answers. The occurrence revision is the initial workspace revision. After a retry the comparison names the revision actually evaluated. Follow the trace to `audit.list` and the run to `run.show` to distinguish a request from delivery.
6. `routine.pause` needs a fresh decision by someone with `service.act`. It stops future checks and invalidates any outstanding read. It does not cancel a run already requested. A change to an effective dependency or service scope pauses the clock **and** invalidates pending deliveries, even after a revert. The server rechecks host bindings at use. Re-enabling cannot repeat a completed local date.

## Triggers

- **Schedule:** a time or interval in a named timezone
- **Dataset update:** a new [publication](../data/publication.md) of a [dataset](../data/dataset.md)
- **Event:** a matching typed [event](event.md) from a specified connection, function or platform source. [Webhooks](webhook.md) can bring events in or deliver them out.
- **Record change:** a committed transition, such as an invoice moving from pending to approved. Matching the new state alone does not imply a transition.
- **Metric threshold:** evaluate a governed metric after a relevant publication or on a schedule. Fire on crossing the threshold, not on every refresh while beyond it. Establish the initial baseline without firing. A failed evaluation does not reset it.
- **Run outcome:** a named function succeeds or fails.
- **Manual:** an authorized caller explicitly starts the routine. Starting it as a service requires permission to invoke that routine, not just access to its function.

## Rules

- Each firing not skipped by the routine creates one [run](run.md), whose cause is the routine and the time or event.
- `run_as` is required. Setting it requires permission to act as that [principal](../kernel/operation.md#who-can-call).
- `overlap` says what to do when the last run is still active: `skip`, `queue` or `allow`.
- `missed` says what to do after downtime: `skip`, run the `latest`, or run `all`.
- The same event never creates two runs of this routine. Preserve the causal chain through all child runs and emitted events.
- Evaluate trigger conditions as the authorized principal. If that authority is lost, pause and notify the owner. Trigger data is not proof of human approval.
- Pausing a routine leaves active runs alone.

## Cooldowns

A cooldown limits how often work starts, not how many runs can be active. Put it on a routine to suppress whole runs or on an [action step](function.md#action-cooldowns) to suppress only that delivery. Neither has a cooldown by default.

```yaml
cooldown:
  duration: 1h
  by: [product_id]
  during: latest
```

- `cooldown: 1h` is shorthand for a one-hour window with `during: skip` and no grouping. A routine's window starts when the platform commits a new run for it. A skipped trigger does not start a window.
- Each routine or function step has its own windows within the workspace. `by` names typed fields of the mapped input. Every distinct combination gets a separate window. Missing key values fail validation rather than grouping unrelated work together.
- `skip` records the suppression and does no work. `latest` keeps only the last eligible candidate received during the window. New arrivals do not extend the window. At expiry, recheck relevance, current authorization and normal execution rules. If the candidate is stale or withdrawn, record why it did not run.
- Persist deadlines and pending candidates across restarts. Decide atomically per key so simultaneous arrivals cannot both win. Record suppressed and superseded attempts with their cause and deadline. Duplicate delivery of the same event and retries of existing work are not new candidates.
- Cooldowns never clear pending decisions, settle uncertain outcomes or replace [overlap checks](action-record.md#overlapping-actions). A deferred candidate cannot inherit another candidate's approval.

For example, 50 inventory updates for one product arrive within an hour. The first starts a run. After a restart, only the last pending update starts another run at expiry if still relevant. Another product need not wait.

## Open questions

- Is pausing a published change or operational state? Operational state is faster in an incident.
