---
concept: connector
area: data
status: draft
summary: "A reusable package that teaches the platform to communicate with one outside system."
---

# Connector

A reusable package that teaches the platform to communicate with one outside system.

## Standard library

Hydro ships a [standard library](../../../packages/connectors/src/index.ts) of reviewed connectors. A provider is a module in the library, not a product dependency for every workspace. The catalog declares available capabilities. A [connection](connection.md) selects a provider and a host-bound account. Installing the library enables no accounts, permissions, schedules or loads.

The server currently supports a bounded order reader, operational action connectors and a warehouse binding. Bulk raw ELT extractors belong in [Dipper](https://github.com/ask-dipper/dipper), not Hydro. Keep the provider's operation name, versioned contract and permission checks stable when moving code.

## Shape

```yaml
kind: connector
name: shopify
auth:
  type: oauth2
hosts: ["*.myshopify.com"]
test: get_shop
streams:
  orders: { key: [id], cursor: updated_at, request: ./requests/list_orders.graphql }
actions:
  get_shop: { effect: read, request: ./requests/get_shop.graphql }
  find_refund: { effect: read, request: ./requests/find_refund.graphql }
  create_refund:
    effect: external
    request: ./requests/create_refund.graphql
    idempotent: { remembered_for: 24h }
    look_up: find_refund
    overlap: { same: [order_id], within: 90d }
    undo: none
    input: ./schemas/create_refund.json
```

## Parts

- **Stream:** records that can be read into a [dataset](dataset.md)
- **Action:** a typed call that reads or changes something in the outside system

- **Event:** a typed notice received from the outside system

A connector can combine these parts. [Webhooks](../work/webhook.md) arrive as events and leave as declared external actions. No separate connector kind is needed for either direction.

## Requests

An outside system often accepts reads and changes at the same host, and even the same path. Knowing the host is not enough to tell them apart, so on the governed path each stream and action declares the exact `request` it makes.

- The platform adds the credential only to a request that matches the declaration of the stream or action now running.
- A request that changes something is built and sent by the platform, from the declaration and the checked input. It belongs to one [action record](../work/action-record.md). Connector code never sends it.
- Connector code may prepare input, page through results and tidy the output.
- A `read` stream or action can make only requests declared as reads. Previews, app refreshes and connection tests use only these.
- `test` names the read used to check a [connection](connection.md).
- The host is the connection's exact host, never the wildcard. A redirect to another host does not carry the credential.
- The platform signs in and renews credentials itself.
- Whoever publishes a connector sees which requests are declared as reads, because the platform relies on that being true.

### Shopify orders

The warehouse connector must support full order history, including customer contact and address fields, lines, discounts, taxes, payments, refunds, fulfillment and attribution. Follow the [privileged analytics rules](../../SECURITY.md#personal-data-and-privileged-analytics). A development store is not required for a production read.

Check the installed app's effective access before loading. Full coverage needs `read_orders`, `read_all_orders`, location access, merchant-managed and third-party fulfillment order access, and Shopify approval for the protected customer fields requested. A successful shop identity check or recent order read does not establish full access. Report missing permissions without requesting write access or changing grants.

### Shopify test stream

The [built-in reader](../../../packages/connectors/src/shopify.ts) sends two fixed GraphQL reads to one configured `myshopify.com` host. It verifies the API version and the shop's numeric identity on every page. Only the identity check and an order stream are declared. The order's channel is its `attribution.handle`. This subset refuses absent or unsupported handles rather than guessing a channel. No customer name, address, free text or contact field is selected.

The stream covers a half-open processing interval in whole seconds, at most 14 completed days within the last 60 days and no more than 1,000 orders. A repeated order, a search warning, a changed shop or a truncated page sequence fails the whole read. A success is not a point-in-time snapshot. Re-read overlapping intervals to pick up changes. `currentSubtotalPriceSet.shopMoney` is the current subtotal after returns, refunds and discounts. Do not call it pre-tax net revenue.

### Shopify order tag and refund actions

The built-in connector declares two operational actions behind an explicit operator write opt-in (`write: true`):

- `shopify.add_tag` (undo: `shopify.remove_tag`, overlap: `[order_id, tag]`, `remembered_seconds: null`). Before adding a tag, the adapter reads the order's current tags so `action.undo` never removes a tag that already existed and stops with a diff if the order's tag set changed outside Hydro.
- `shopify.refund` (undo: `none`, overlap: `[order_id]`, `remembered_seconds: null`). Refunds a paid order's `SALE` or `CAPTURE` transaction and embeds `hydro:<outside_key>` in the refund note so `action.lookup` can identify whether a specific interrupted run landed in Shopify.

Every lookup and mutation verifies the configured shop ID and API version, refuses redirects and never exposes credentials or raw provider responses.

## Trusted connectors

When an ordinary client library must construct its own requests, a connector can set `trusted: true`. This authorizes reviewed code, not a privileged plugin.

- [Only a person](../kernel/operation.md#only-a-person) allowed to trust connectors can publish one. Review each new code or dependency version.
- Custom network code uses the same [sandbox rules](../work/sandbox.md#custom-network-access) as a function step. It cannot claim to be a read. Trusting a connector does not grant direct credential access.
- Keep declared requests for any read-only stream, refresh or connection test. A connector without a safe test reports that testing is unavailable rather than running custom network code.

## Databases

A connector can read from another database, such as BigQuery or Postgres, to load its data into the [warehouse](../kernel/workspace.md).

```yaml
kind: connector
name: bigquery
type: database
streams:
  sessions: { table: analytics.sessions, key: [session_id], cursor: updated_at }
  daily_spend: { query: ./queries/daily_spend.sql, key: [day, campaign_id] }
```

- Each stream names a `table` or a `query`. That takes the place of a declared `request`.
- The platform connects and reads. The credential never enters a sandbox.
- The [connection](connection.md) must sign in with an account that can only read. Testing the connection warns if the account can write.
- For now, a database connector has streams only. The database is not a second warehouse, so metrics and queries never run there.

## MCP servers

A connector can use a remote MCP server. Its tools become actions, so people, functions and agents reach them through the platform like any other. An outside agent such as Claude can use Gmail this way without connecting to Gmail itself.

```yaml
kind: connector
name: gmail
type: mcp
server: https://mcp.example.com/gmail
auth: { type: oauth2 }
actions:
  search_threads: { effect: read }
  create_draft: { effect: external, undo: none }
  send_message: { effect: external, undo: none }
```

- The platform cannot check what a tool really does, so an MCP connector follows the rules for [trusted connectors](#trusted-connectors).
- Only listed tools can be called. A tool added by the server stays off until someone lists it.
- A tool is `external` with `undo: none` unless the connector says otherwise. The server's own claim that a tool only reads is shown to the person deciding, and never applied by itself.
- The platform keeps each tool's description and input schema as they were when published. If the server changes one, that tool stops until the new version is published.
- The platform calls the server. The credential and the server's address are not given to agents.
- Tool descriptions and results are untrusted text.

## Undo

```yaml
actions:
  add_tag: { effect: external, undo: remove_tag }
  create_draft_order: { effect: external, undo: { action: delete_draft_order, within: 24h } }
  send_campaign: { effect: external, undo: none }
```

- An action has an `undo` only if reversing it leaves nothing behind. A sent email or a payment never qualifies.
- Undo reverses only what the action changed. Adding a tag that was already there changes nothing, so undoing it removes nothing. An action that cannot tell has `undo: none`.
- After `within` passes, the action can no longer be undone.
- Agents may propose an `undo`. The person publishing the connector sees each new one and accepts it, because it removes a question people would otherwise be asked.
- The same action can have lasting effects in one account and none in another. A [connection](connection.md) can list `cannot_undo` actions, such as a tag that triggers an email.

## Overlap

`overlap` says when two separate actions might be the same thing done twice. The platform then [asks a person](../work/action-record.md#overlapping-actions) before the second one.

- `same` lists the inputs that must match, within one outside account. Leave out details that can differ, such as an amount or a note.
- `within` limits how far back to look.
- Use it where a second action is possible but unusual, such as a refund on an order. Do not use it where repeats are normal, such as posting to a channel.
- It is different from `idempotent`, which makes one request safe to retry. Two people asking are two requests.

## Rules

- A connector holds no credentials and knows nothing about a particular account. Those belong to a [connection](connection.md).
- Each stream declares its key and, if it supports incremental reads, its cursor.
- Each action declares its input, output, effect and whether repeating it is safe. If it is, it says how long the outside system remembers a key.
- `look_up` names a `read` action that finds out whether an [unknown](../work/action-record.md) action happened.
- Connector code runs in a [sandbox](../work/sandbox.md).
- Agents can build connectors through the normal [change](../kernel/change.md) process.

## Open questions

- How are connectors versioned and shared between workspaces?
- Should a connector have a third part, a **sync**, that sends many rows out and keeps them up to date? Examples are customer segments in Klaviyo, or a copy of a dataset in BigQuery. An action suits one change at a time. A sync would need to send only changed rows, record results by batch, list rejected rows, and have rules for hidden data leaving the workspace and for undo. Left out of the first version.
