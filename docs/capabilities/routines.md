# Routine capabilities

One daily comparison can wake on a controlled clock, recover from a crash and deliver a single test notification. Events, webhooks, general triggers and real notification channels are specifications only.

[Evidence scale](README.md#evidence-scale) · [Acceptance cases](acceptance.md)

## Capabilities

| Capability | Level | Evidence and limits | Acceptance gap |
|---|---|---|---|
| [Manual service routine](../concepts/work/routine.md#terminal-workflow) | 3 | [Routine operations](../../packages/work/src/routine.ts) and [tests](../../test/routine.test.ts) start through the CLI. The service uses its own grants. One declared test action. | Record a headless demo in which one person starts service work and a different person approves it. |
| [Authorized version](../concepts/work/routine.md#authorized-versions) | 3 | An edit without `service.act` leaves the pinned version running and shows `update_waiting`. [Tests](../../test/routine.test.ts) cover deletion and a conditional reviewer. Pins one function and connection, not child code or an environment. | Run [core test 1](../architecture/core-tests.md#1-change-what-a-service-runs) with a child-function edit and a code-only edit. |
| [Daily scheduled comparison](../concepts/work/routine.md#scheduled-comparison-on-a-test-installation) | 1 | Cube-based BI metric comparisons moved to [Dipper](https://github.com/ask-dipper/dipper). | Wire Dipper threshold events into Hydro routines. |
| [Skipped and repeated local times](../concepts/work/routine.md#daily-clock) | 3 | [Calendar tests](../../packages/calendar/test/calendar.test.ts) chain a year of ticks. | Decide the rule for intervals and sub-daily schedules, then repeat both clock changes. |
| [Missed checks](../concepts/work/routine.md#rules) | 1 | Scheduled BI checks moved to Dipper; manual routines remain in Hydro. | After three missed ticks, show zero, one and three runs for `skip`, `latest` and `all`, with a bound on `all`. |
| [Routine overlap](../concepts/work/routine.md#rules) | 2 | Manual routines allow overlap in [routine operations](../../packages/work/src/routine.ts). | Specify the queue bound. Then restart with two queued firings and run each once in order. |
| [Recover a clock decision](../concepts/work/routine.md#scheduled-comparison-on-a-test-installation) | 1 | Cube-based clock checks moved to Dipper. | Run two server processes against one database and show one decision per routine and date. |
| [Pause and invalidate](../concepts/work/routine.md#scheduled-comparison-on-a-test-installation) | 1 | Cube-based clock checks moved to Dipper. | Tell the owner when a lost grant or dependency pauses a routine. |
| [Inspect routine history](../concepts/work/routine.md#scheduled-comparison-on-a-test-installation) | 1 | Cube-based clock history moved to Dipper. | Decide retention and paging for general routine history. |
| [Dataset, record, metric and run triggers](../concepts/work/routine.md#triggers) | 1 | The [schema](../../packages/work/src/definition.ts) accepts manual triggers only. | Publish once and start each of two subscribers once. Cross a threshold once across ten refreshes. Kill before each start. |
| [Cooldowns](../concepts/work/routine.md#cooldowns) | 1 | No `cooldown` field in the [schema](../../packages/work/src/definition.ts) for routines or action steps. | Receive 50 updates for one product within an hour and restart. Start the first and the last only. Another product starts at once. |
| [Typed events](../concepts/work/event.md) | 1 | No event store, `emit` step or subscription found. The run [outbox](../../packages/server/src/worker.ts) only starts and wakes known runs. An audit event is not a trigger. | Run the [event scenario](../concepts/work/event.md#acceptance-scenario). One subscriber fails and the other is not repeated. |
| [Causal loop limits](../concepts/work/event.md#dispatch-and-access) | 1 | The fixed daily trigger cannot be started by its own output. [Follow-up 29](../architecture/pressure-test-follow-up.md#29-fire-a-routine-from-its-own-output) is proven only for that clock. | Create direct and two-routine loops. Stop at a chosen depth and fan-out, and name the branch and reason. |
| [Event retention and replay](../concepts/work/event.md#open-questions) | 0 | The spec leaves payload retention, key retention and who may replay open. | Decide all three. Then replay one event to rebuild data and show zero outside effects. |
| [Inbound webhook](../concepts/work/webhook.md#inbound) | 1 | No receiving route or signature check in the [HTTP server](../../packages/server/src/http.ts). | Send valid, altered, stale, oversized and wrong-account requests. Only the valid one is stored. Lose its reply, redeliver and start nothing extra. |
| [Outbound webhook](../concepts/work/webhook.md#outbound) | 1 | [Connector delivery](../../packages/work/src/connector.ts) has a stable key, refuses redirects and targets a loopback test receiver. It uses a bearer token, not a signed body with a timestamp. | Verify the exact body at an isolated TLS receiver, rotate the secret mid-retry and keep one delivery ID. |
| [Test notification](../concepts/work/routine.md#scheduled-comparison-on-a-test-installation) | 1 | Cube-based scheduled notifications moved to Dipper. | Deliver to one real channel in a test account and reconcile an ambiguous reply. |
| [Pull notifications from the inbox](../concepts/kernel/inbox.md) | 3 | [Inbox](../../packages/work/src/inbox.ts) lists decisions, input and settlements. [Tests](../../test/publication-guards.test.ts) page sections independently. Nothing is pushed. Snooze and suggestions are not established. | Snooze a request, pass its reminder and show it again before its deadline for that person only. |
| [Notification channels, digests and escalation](../concepts/kernel/inbox.md#open-questions) | 0 | No channel, recipient preference or escalation rule is specified. | Choose the first channel, its payload limits and who is next when nobody answers. Then test a removed recipient. |

## Production bar

All conditions are open. Items marked *proposed* are suggestions from this audit, not decisions in the specs.

- **Clock:** Exactly one recorded decision per routine and local date through restarts, both clock changes and two competing processes. *Proposed:* 30 days on a non-production host, with 99% of decisions starting within 60 seconds of the tick.
- **Freshness:** Zero notifications from missing, stale, superseded or unauthorized data. Every check says why it did not send.
- **Events:** One dispatch decision per accepted event and subscription. *Proposed:* 10,000 events with 1% duplicates and a kill every 1,000, with none lost after acknowledgment.
- **Webhooks:** No run from an invalid sender, and no acknowledgment before the event is saved. *Proposed:* set the body limit, timestamp tolerance and rate per connection before testing.
- **Loops:** *Proposed:* choose maximum causal depth and fan-out, then show both limits stop only the offending branch.
- **Notifications:** Each has a live request, a permitted recipient and a visible delivery outcome. No restricted title, count or value leaves Dipper. An uncertain delivery is settled, not resent blindly.
- **Ownership:** A paused or unauthorized routine reaches its owner. *Proposed:* within five minutes.

Decisions needed first:

1. Whether pausing is a published change or operational state. The daily subset already treats it as operational state.
2. The first webhook signature schemes, and what to do with providers that have no stable event ID.
3. Event retention and replay rules.
4. The first notification channel, digest rules and escalation path.
5. Limits for `missed: all`, `overlap: queue`, causal depth and fan-out.

## Verify

Needs Node 26, Docker and cached `postgres:18.7` and `cubejs/cube:v1.8.50` images. These commands use a fixture shop, a controlled clock and a loopback receiver. They need no account or credential and enable no live schedule.

```sh
pnpm install --offline --frozen-lockfile --ignore-scripts
node --test packages/calendar/test/calendar.test.ts
node --test test/routine.test.ts
node --test test/schedule.test.ts test/schedule-checks.test.ts
pnpm demo:schedule
```

- Every test command exits 0 with no failed, skipped or canceled tests.
- The schedule suites refuse publication triggers, `missed: all` and a daily `overlap: allow`.
- `pnpm demo:schedule` prints two attempts and one acceptance after a forced restart. After the pause, moving the clock one day sends nothing.

There is no command yet that exercises an event subscription, a webhook or a real notification channel. Do not report those as passing.
