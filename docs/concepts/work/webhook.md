---
concept: webhook
area: work
status: draft
summary: "An authenticated web request that carries an event into or out of the workspace."
---

# Webhook

An authenticated web request that carries an [event](event.md) into or out of the workspace.

## Shape

A [connector](../data/connector.md) can receive, send or do both. A generic webhook connector supports systems without a dedicated integration. These are excerpts from two connector definitions:

```yaml
events:
  order.created:
    version: 1
    input: ./schemas/order_created.json
    source_id: event_id
    verify: signed_request
```

```yaml
actions:
  send_order:
    effect: external
    undo: none
    request: ./requests/send_order.yaml
    input: ./schemas/fulfillment_order.json
    sign: true
```

The `send_to_fulfillment` function from the [subscription example](event.md#shape) sends only the fields the recipient needs:

```yaml
- id: notify
  action: fulfillment.send_order
  connection: fulfillment_partner
  with:
    order_id: "${{ input.order_id }}"
```

## Rules

### Inbound

- Give each receiving [connection](../data/connection.md) its own endpoint. Verify the sender against that connection before accepting an event. A hard-to-guess URL alone is not authentication. Verify signed payloads against the original request bytes and enforce the sender's freshness and replay rules.
- Bound request size and rate. Validate the event type, version, account and payload. Reject invalid requests without dispatching work. Treat authenticated payloads as untrusted data, never as instructions or authority.
- Require a stable source event ID for duplicate detection. Scope it to the workspace, receiving account and source's ID namespace. Identical redeliveries return success without another dispatch. Conflicting content under the same ID is refused and flagged. Do not collapse distinct events just because their data matches.
- Acknowledge only after durable acceptance, without waiting for subscribers. If saving fails, return a retryable failure. Acknowledgment means received, not that downstream work succeeded.

### Outbound

- Subscribe a routine to a platform, connector or function event. Its function maps permitted fields into a declared connector action. Never forward the entire incoming request, credentials or private workspace metadata by default.
- The connection fixes the approved destination. Use encrypted transport, refuse redirects and enforce outbound network restrictions. The platform signs the exact body with the delivery ID and timestamp using a destination-specific secret. Support verification and secret rotation without exposing keys in definitions, payloads or logs.
- Each destination has its own [action record](action-record.md), stable delivery ID and outcome. Include the event type, schema version, occurrence time and mapped data. Distinguish a new delivery from a retry; keep the same ID and payload on retries. A signature authenticates a delivery, not whether it is safe to repeat.
- Treat success as acknowledgment by the receiver, not proof of its downstream effects. Retry transient failures with bounded backoff only when the prior attempt is known not to have happened or the receiver guarantees deduplication for the entire retry window. Otherwise an ambiguous outcome becomes `unknown` and reaches the [inbox](../kernel/inbox.md). Never promise exactly-once delivery across systems.
- Expose delivery attempts, timestamps, response status and next steps through the CLI and other interfaces. Redact secrets and restrict payload access. Manual resend follows the same action, overlap and authorization rules. Tests and previews deliver nothing to live destinations.

## Acceptance scenario

An invalid signature starts no run. A valid request is stored but its acknowledgment is lost. Redelivery starts no extra run. The outbound receiver accepts the order and times out. With deduplication, retry the same delivery ID and count one accepted order. Without it, send nothing further until the outcome is settled.

## Open questions

- Which verification schemes should the generic connector support first, and how should providers without stable event IDs be handled?
