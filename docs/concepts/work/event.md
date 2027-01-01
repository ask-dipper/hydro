---
concept: event
area: work
status: draft
summary: "A typed notice that something happened, which routines can respond to independently."
---

# Event

A typed notice that something happened, which [routines](routine.md#triggers) can respond to independently.

Call a function when the caller depends on its result. Emit an event when other work may follow but the producer does not need to know who subscribes. An [audit event](../kernel/audit-event.md) records accountability; it is not automatically a trigger or an outgoing message.

## Shape

An incoming [webhook](webhook.md) becomes a recorded event:

```yaml
address: event/821
source: connection/main_store
source_id: evt_1042_created
type: order.created
version: 1
occurred_at: "2026-12-30T09:00:00Z"
received_at: "2026-12-30T09:02:00Z"
data:
  order_id: "1042"
```

A routine subscribes to the source and event type, not to every event with the same name:

```yaml
kind: routine
name: notify_fulfillment
trigger:
  source: connection/main_store
  event: order.created
  version: 1
function: send_to_fulfillment
with:
  order_id: "${{ event.data.order_id }}"
run_as: service/fulfillment
```

## Rules

### Producing events

- The platform emits events for committed record changes, completed publications and run outcomes. Connectors and [functions](function.md#emitting-events) declare their own event names, versions and payload schemas. Publishing validates subscription bindings and shows affected routines when a schema changes.
- Only the authenticated source may emit its declared events. The platform assigns the address, source, arrival time and causal links. Payload fields never select the principal, subscription or destination.
- Save an internal event together with the change or completed step that caused it. A retry of the same emission returns the same event. A failed transaction emits nothing. Preserve occurrence and arrival times separately; delivery order is not guaranteed.

### Dispatch and access

- Persist the event and enough information to recover the subscriptions in force at acceptance. New subscriptions do not silently receive past events. Each matching routine gets an independent decision to start, wait or skip under its own rules. Deduplicate by event and routine, not by payload. One failing subscriber never rolls back the producer or repeats another subscriber.
- Require permission to subscribe to the source and to authorize the routine. Recheck the routine's current principal and source access before delivering data. Route only permitted fields. If required fields are unavailable, pause and notify the owner without disclosing them. Receiving an event never grants permission to perform its suggested action.
- Record the originating event, parent run and each dispatch outcome. Refuse a routine re-entering the same causal chain and bound chain depth and fan-out. Stop the offending branch and notify its owner. Outside systems can lose causal links, so also bound incoming rates and outgoing work.
- The CLI, apps and agents can inspect authorized event history and resulting runs. A test can inject a fixture only into an [isolated scenario](test.md), never as a real provider event.

## Acceptance scenario

Receive the same order-created webhook twice, restarting after durable acceptance but before dispatch. Fulfillment and fraud screening each start once. Fraud screening fails; fulfillment is not repeated. A second store using the same source ID produces an independent event. A routine that emits its own triggering event cannot run indefinitely.

## Open questions

- How long should payloads and deduplication keys be retained for each source?
- Who can explicitly replay historical events, and how should a replay distinguish rebuilding data from repeating outside effects?
