# Connectors and the first read-only shop

**Status:** draft. Setup and offline listing work with simulated stores only. The pull, routine and live account steps are proposed.

## Problem

A shop owner wants to know what to reorder. Today they have to prepare a pretend stock file before Dipper can help. They should be able to connect their store from the CLI, see exactly what Dipper can access and try a routine without risking a real purchase.

The next shop should need only its own settings and credentials. The next connector should reuse the same limits, approvals and records.

## Behaviour

### What ships together

Dipper ships with a library of supported **connectors**. A **connection** is one business's use of a connector. For example, two stores can both use Shopify without sharing credentials, data or limits. See the [glossary](../../GLOSSARY.md).

| Responsibility | Example |
|---|---|
| Connector | Knows how to talk to Shopify and which operations it supports |
| Inbound pipeline | Retrieves products, stock or sales, including all pages |
| Connection | Names the store and declares what this workspace may use |
| Routine | Decides what to reorder and explains why |
| Dipper core | Checks permissions and limits, asks for approval and records the result |

A connector can support reads, actions or both. Supporting an operation never grants permission to use it. The connector must support it, the account must permit it and the connection must allow it. A routine can only narrow those permissions.

### 1. Connect a shop

Start with the [simulated store exercise](../../examples/README.md#connect-a-simulated-store). Demo files require `simulation: true`. The CLI accepts only the two example stores and their public demo values. It uses the operating system's credential store, separate from any future live credentials. No Shopify requests are made.

The intended live flow, from an empty private folder with no separate setup command:

```text
$ dipper connect shopify
Store domain: example-shop.myshopify.com
Access token: [hidden]
Verified: Example Shop
Read: products, inventory, orders
Write: none
Saved connections/shopify.yaml

$ dipper connections
NAME     TYPE     ACCOUNT       ACCESS     LAST PULL
shopify  shopify  Example Shop  Read-only  Never
```

The first command verifies the account and permissions, then shows what was saved. The second lists configured connections, including file connections, without contacting outside systems. It distinguishes last verified access from current availability.

The file is the source of truth for configuration. For example:

```yaml
type: shopify
store: example-shop.myshopify.com
reads: [products, inventory, orders]
```

The filename gives the connection its name. The default is `shopify`. Support named connections from day one: `dipper connect shopify --name outlet` creates `connections/outlet.yaml`, and `dipper pull outlet` refreshes only that store. Names must be unique across connector types. Reusing a name for a different store or connector fails and leaves the original untouched. A person may edit the file or write it by hand. Running `dipper connect shopify` again offers to verify the existing settings or replace the credential. It never silently overwrites a file, broadens access or changes accounts.

- Store credentials outside the workspace in protected storage, bound to the workspace, connection and verified account. Never put them in arguments, files in Git, logs, errors, routine input or AI context.
- A copied workspace needs its own authorization. Editing the domain cannot redirect an existing token. Validate the destination before sending credentials.
- For this trial, refuse write-capable credentials, missing or unverifiable permissions and unverified stores. Explain how to correct the problem. If secure storage is unavailable, stop. A failed setup leaves no usable partial connection and preserves any previous working setup.
- An unsupported connector name lists the supported choices. Dipper never downloads a connector or loads connector code from the workspace.

### 2. Pull data on demand

```text
$ dipper pull shopify
Example Shop: products, inventory and the last 30 days of sales
Complete. 128 variants, 2 locations. Saved at 10:42 UTC.
```

Recheck access before pulling. Fetch only what the routine needs: stable product variant and location identifiers, available stock and sales quantities for a stated period. Exclude customer names, addresses and contact details. Describe the time window, units, treatment of returns and location coverage alongside the data.

Start with local storage. Keep the last 30 complete snapshots per connection under `.dipper/data/<connection>/` in the private workspace, excluded from Git. A snapshot is the data from one successful pull, not one day. Publish it only after all pages pass validation, then prune the oldest excess snapshots. Failed pulls never displace a good one. Routines read one snapshot at a time, so pulling twice never doubles sales.

Keep a separate record of every attempt in Dipper's state database: account, connection, time, coverage, outcome and snapshot ID on success. These records and proposal explanations survive snapshot pruning. Never retain raw responses containing customer details.

A failed page, expired token or incomplete response fails the pull. Keep the previous complete result intact. Show the failed attempt and last success separately. Never turn missing stock into zero or silently run on an older result.

### 3. Try a routine without placing an order

In the example shop, a routine reads the complete pull and proposes additions to a separate local file connection. Connecting a store alone creates no routine. The shop owner chooses the routine and limits.

```text
$ dipper reorder
Source: Example Shop, pulled at 10:42 UTC
#1 Blue mug, 12 oz (place-order)
  quantity: 24
  Why: 30 sold in 30 days, 6 available
  Destination: orders.json (simulation)
Approve? y, n, or Enter to decide later:
```

The example shop replenishes one shared pool of stock. These rules belong to its routine:

- Calculate one quantity per variant across all active locations. Sum available units once per location. Use store-wide sales once, even when two locations sell the same variant. The example assumes stock can move between locations.
- Use orders placed in the last 30 complete calendar days in the store's time zone, ending at today's midnight. Count fulfilled units from non-cancelled, non-test orders, less units returned against those same sales by the pull. A refund alone is not a physical return. Do not add returns to inventory again.
- Suggest `max(0, net units sold − available units)`. Skip zero. For example, 34 fulfilled, 4 returned and 6 available across two locations (2 + 4) gives a proposal for 24.
- Skip untracked variants and explain why. If required quantities or location coverage are unknown, report the gap and make no suggestion for that variant. Never substitute zero.

The connector supplies the facts. The routine owns the 30-day target and the calculation.

The proposal identifies the source snapshot and destination. A newer pull or changed source account invalidates a waiting proposal. A failed refresh blocks decisions based on that source until a successful pull and fresh run.

Use the [existing proposal rules](001-routines.md). Over-limit proposals are blocked. Approval changes only the local file. No Shopify write or supplier message is possible through this connector.

### Outbound connectors later

An outbound connector describes supported actions, required permissions, what will be sent and how to check the outcome. The core decides whether a specific change may proceed. A connector cannot grant approval, relax a limit or replace the approved change.

Before a real write, recheck the account, permissions, limits and relevant data. Record the attempt first. If the outcome is uncertain, do not retry blindly. Block conflicting changes until the result is known. Real writes still depend on the safeguards in [roadmap step 5](../../ROADMAP.md).

### Maintaining the library

Keep supported connectors under `connectors/<system>/` in this repository. Ship, test and version them with Dipper. System-specific vocabulary belongs there, outside the general core. Each connector documents its operations, permissions, data meanings, failure behaviour and how to test it with invented data.

Vendor the Shopify read pipeline selectively under `connectors/shopify/`. Reuse the product, inventory and order queries after narrowing them to the fields above. Port pagination, response parsing and error handling to Go and carry over the relevant test cases with invented data. Verify ownership and licensing, retain required notices and check for secrets before copying any material. Reimplement anything that cannot be published.

The connector ships in the Dipper binary. Leave behind the Python runtime, orchestration, warehouse loaders, private configuration and deployment tooling. Connecting and pulling must work without a separate pipeline installation or access to a private repository.

**Proposed contribution policy:** eventually accept outside changes to connectors only. Maintainers review permissions, data handling, dependencies and tests before inclusion. Changes to core policy stay with maintainers. The [current contribution policy](../../README.md#develop) stays in effect until we publish a connector guide, shared checks and review rules.

## Not included

- Live purchases, Shopify writes, scheduled pulls or a general analytics model.
- A connector marketplace, runtime plugins or arbitrary workspace-supplied connectors.
- Migrating an entire previous platform or publishing any customer workspace.
- Claiming that local scripts are isolated. Use trusted routines only. Before the private trial, verify that routine processes cannot obtain the store credential, including through inherited access to its storage.

## Done when

1. On a clean install, a made-up shop connects through the CLI against a simulated Shopify service. Listing works offline. A hand-written file can be verified too.
2. Tests cover wrong store, missing permissions, write access, failed credential replacement and a copied workspace. A unique test token never appears in workspace files, command output, records or routine input.
3. A multi-page pull produces the expected stock and sales. Repeating it gives the same totals. Failing a later page preserves the last complete pull and blocks stale decisions.
4. The shop routine proposes the expected quantities. Tests cover blocked, rejected, stale and approved proposals. Only an approved proposal changes the pretend destination, once. The simulated service receives no writes.
5. The shop, café and builder file examples still pass offline. A clean public checkout builds and tests without private dependencies or credentials.
6. After those checks, use the same released CLI in a separate private workspace with authorized read-only access. Connect, pull and compare a sample of stock and sales with the store for the same period. Record pass or fail privately. No customer data enters public tests or CI.
7. Connect two simulated stores in one workspace. Pulling or replacing credentials for one leaves the other's settings, credentials and snapshots untouched. A conflicting name cannot redirect a connection.
8. After 31 successful pulls, 30 snapshots and 31 attempt records remain. A failed 32nd pull adds one failure record and removes no snapshot. No snapshot appears in Git.
9. A two-location fixture produces one proposal for 24. Cancelled orders and money-only refunds do not change it. Untracked variants and missing quantities produce explanations instead of orders.
10. The release binary connects and pulls from the simulated store on a machine without Python, a warehouse or a pipeline service.
