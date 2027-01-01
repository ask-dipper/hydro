---
concept: connection
area: data
status: draft
summary: "One configured, authenticated account in an outside system."
---

# Connection

One configured, authenticated account in an outside system.

## Shape

```yaml
kind: connection
name: shopify_main
connector: shopify
config:
  shop: acme.myshopify.com
credentials:
  access_token: secret://shopify_main/access_token
limits:
  concurrent_requests: 4
cannot_undo: [add_order_tag]
```

## Request limits

A connection can limit requests across all functions, agents and routines using it:

```yaml
limits:
  concurrent_requests: 5
  requests_per_minute: 100
```

Count each outgoing attempt, including retries. Both limits apply alongside the provider's own limits. [Queue excess work](../work/run.md#execution-priority) instead of giving each caller a separate allowance.

## Rules

- A connection uses exactly one [connector](connector.md). A connector may have many connections.
- Credentials are [secret](../kernel/secret.md) references.
- [Access](../kernel/group.md) and [policy](../kernel/policy.md) apply per connection, so production and test accounts can differ.
- Limits are shared by every run that uses the connection.
- A connection records the outside account it reaches. Pointing it at a different account stops actions already waiting on it.
- `cannot_undo` lists actions whose [undo](connector.md#undo) is not good enough in this account, such as an order tag that triggers a shipment. A connection can only be stricter than its connector.
- `connection.test` takes a connection name, not a URL, method or body. It requires an explicit grant, releases the workspace lock before the read, never follows redirects, and rechecks access before revealing the result. The loopback test connector uses only the bound account's authenticated `GET /status`. It requires a 200 reply of `{"ok":true}` within a second, bounded to 4 KiB. A test reports readiness, not the response body.
- Test only through a connector's declared [read](connector.md#requests). Without one, report that testing is unavailable. Never substitute a custom network step.
- Connection health is operational state, not part of the definition.
- Removing a connection stops new calls and keeps the datasets already loaded.

## Terminal checks

In the headless server a definition names a connector and an account alias. Only the host supplies the credentials and exact endpoint. Keep both out of Git, history and command arguments. For example:

```yaml
kind: connection
name: orders_source
connector: shopify
account: trial
```

- `DIPPER_SHOPS` is a JSON object keyed by alias. Each entry supplies `host`, `shopId` (the full Shopify shop GID) and `token`. Only an existing access token is supported. The server does not refresh it. A successful identity check returns currency, timezone and whether Shopify says this is a partner development store. It does not check order permission.
- `DIPPER_WAREHOUSES` is a JSON object with at most one alias. Its entry supplies `host`, `account` (the first part of the Snowflake host), `user`, `role`, `compute` and `privateKey` (RSA PEM). Use `connector: snowflake`. The server signs in with the requested identity in a short-lived subprocess, disables secondary roles, verifies the session and signs out. It does not prove the role is read-only. No SQL is accepted.
- Run `pnpm dipper connection test --input '{"connection":"orders_source"}' --effect-limit read` as a person with `connection.test` on that exact connection. An unsuccessful probe returns `ready: false`, not the provider's errors. A missing host binding blocks the operation.
- `pnpm dipper status` never contacts Snowflake. It shows `not_configured` when there is no bound warehouse the caller can test. Otherwise it shows `unchecked` until a test, then `ready` or `unavailable` for up to one minute. Editing the workspace or restarting the server clears that evidence.

### Reading a record copy

A host can set `records` on the warehouse account to `{"dataset":"plans","database":"DIPPER_DEV","schema":"DIPPER_TEST_0123456789ABCDEF0123456789ABCDEF"}`. Only the [disposable record proof](editable-dataset.md#checking-a-copy-against-live-saves) uses these four tables. Choose an uppercase development or test database and the actual random schema the proof created. No write statements, SQL input or caller-chosen identifiers. Use a separate read-only role for the reader. The disposable development experiment used the schema owner for both sessions, so it does not demonstrate writer isolation.

### Bounded warehouse read

As a person with both `connection.test` and `connection.verify`, run:

```sh
pnpm dipper connection verify --input '{"connection":"warehouse"}' --effect-limit read
```

Use the name of a Snowflake connection. The host can opt in by adding `probe: {database, schema, table}` to that account in `DIPPER_WAREHOUSES`. Use a small plain table and simple uppercase identifiers. Do not point it at a view that could run an expensive or unsafe query. Neither the person nor a workspace definition can choose the SQL or table.

The server verifies the identity, counts at most one row and requires confirmed sign-out. Only then does it return `verified: true` and `has_rows`, plus the connection and account aliases. This diagnostic reveals **whether the source is empty**, without applying dataset rules. Grant it accordingly. It is not a metric, an unrestricted SQL grant or proof that a load will succeed. Any policy on either operation blocks it. Agents cannot call it. Failures after dispatch return `unavailable`. Only `connection.test` updates the short-lived identity status.

### External order comparison

An operator can opt into one read of an existing table. This is **ungoverned**: the answer uses every shop and channel the Snowflake role can see, regardless of dataset policies. It cannot accept SQL or a table name from a user. It is not the test metric and gives no evidence of a complete or fresh load.

- Configure `comparison` on the account in `DIPPER_WAREHOUSES`, alongside the identity and optionally `probe`. For example: `{"source":{"database":"TRIAL","schema":"SALES","table":"ORDERS"},"timezone":"America/Denver","currency":"USD"}`. Use a read-only role with usage on the database, schema and compute, and select on only that table. The host must check grants. Dipper verifies the session, not the grants.
- Grant `warehouse.compare` explicitly on the connection through a group. Administrator status alone does not suffice. Also require `connection.test`. A policy on either operation blocks the read. There is no delegated result channel. Never grant this access in place of a filtered metric.
- As a person: `pnpm dipper warehouse compare --input '{"connection":"warehouse"}' --effect-limit read`. Dipper rechecks the caller, workspace and dates before returning anything. Amounts are not in diagnostics, receipts or audit events. The trace identifies the connection and links the reporting dates, currency and observation time to Snowflake through its query ID. It is not a publication ID.

One statement checks both local days: yesterday and seven dates earlier. The read expects a base table with `SHOP_ID`, `ORDER_ID` and `CURRENCY_CODE` text, `PROCESSED_AT`, `CANCELLED_AT` and `UPDATED_AT` zoned timestamps, a boolean `TEST` and numeric `CURRENT_SUBTOTAL_PRICE_SHOP_AMOUNT` with at most ten decimal places. No views or approximate money. A missing processing time anywhere is unsafe. On the two days, reject missing IDs, duplicate (shop, order) pairs or an unknown test flag. For non-test, non-cancelled orders require an amount and the configured currency. Compare current subtotals by processing date. This is not net revenue.

An empty day yields null, not zero. Only compare when both days have amounts. Give no percentage against a nonpositive baseline. Show `freshness: unknown` even with an observation time: there may be missing or late orders. This check does not detect duplicates outside the two days or rows the role cannot see. Snowflake masking can substitute values without a visible warning. Verify the role's view of the source independently. No lookup by individual customer. No result on timeout, ambiguous reply or unconfirmed sign-out.

## Personal connections

A personal connection reaches one person's own account, such as their Gmail. As the CLI prints it:

```yaml
address: connection/maya_chen.gmail
connector: gmail
owner: person/maya_chen
shared_with:
  - to: group/support
    may: [gmail.search_threads]
```

- A person creates one by signing in to the outside account. It is recorded, not a [definition](../kernel/definition.md), so nothing is published and nothing personal enters Git.
- A [group](../kernel/group.md) decides who may create them, and for which connectors.
- At first only the owner can use it, along with [agents](../agent/agent.md) acting for them. [Confirmation](../kernel/confirmation.md) and [policy](../kernel/policy.md) apply as usual.
- Group access to `connection/*` does not include personal connections. Only the owner can share one.
- The owner can share chosen actions with a group, or with a [service](../kernel/service.md) so that a [routine](../work/routine.md) can use them. The platform first says what others will be able to see or do.
- Sharing is a decision [only a person](../kernel/operation.md#only-a-person) can make. Stopping it takes effect at the next action.
- Administrators can see that it exists and with whom it is shared, and can remove it. They cannot use it or read what it returned.
- It stops working, for everyone it was shared with too, when its owner is suspended or removed.
