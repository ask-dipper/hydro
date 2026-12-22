# Connectors and the first read-only shop

**Status:** draft. Setup, offline listing and [read-only queries](../../examples/README.md#query-a-simulated-store) work with simulated stores. Live verification, current inventory and sales are [experimental](../../connectors/shopify/README.md). [The reorder example](../../examples/README.md#suggest-a-reorder) works against a simulated store. A private store comparison is still needed.

## Problem

A shop owner wants to know what to reorder. Today they have to prepare a pretend stock file before Dipper can help. They should be able to connect their store from the CLI, see exactly what Dipper can access and try a routine without risking a real purchase.

The next shop should need only its own settings and credentials. The next connector should reuse the same limits, approvals and records.

## Behaviour

### What ships together

Dipper ships with a library of supported **connectors**. A **connection** is one business's use of a connector. For example, two stores can both use Shopify without sharing credentials, data or limits. See the [glossary](../../GLOSSARY.md).

| Responsibility | Example |
|---|---|
| Connector | Knows how to talk to Shopify and which operations it supports |
| Query | Reads products, stock or sales, including all pages, without keeping a copy |
| Sync pipeline (later) | Maintains selected history in a destination the business chooses |
| Connection | Names the store and declares what this workspace may use |
| Routine | Decides what to reorder and explains why |
| Dipper core | Checks permissions and limits, asks for approval and records the result |

A connector can support reads, actions or both. Supporting an operation never grants permission to use it. The connector must support it, the account must permit it and the connection must allow it. A routine can only narrow those permissions.

### 1. Connect a shop

Start with the [simulated store exercise](../../examples/README.md#connect-a-simulated-store). By default the CLI uses two example stores, public demo tokens and `simulation: true`. Demo setup makes no Shopify requests.

The live path requires an explicit choice, made in a private folder:

```text
$ dipper connect shopify --live
Live account domain: your-store.myshopify.com
Live read-only access: your-store.myshopify.com (products, inventory). Token used once, never saved.
Access token: [hidden]
Verified (live): Your Store
Read: products, inventory
Write: none
Saved connections/shopify.yaml

$ dipper connections
NAME  TYPE  ACCOUNT OR FILE  LAST VERIFIED ACCESS
shopify  shopify (live)  Your Store  Read-only
```

The first command verifies the account and permissions, then shows what was saved. The second lists configured connections, including file connections, without contacting outside systems. It distinguishes last verified access from current availability.

The file is the source of truth for configuration. For example:

```yaml
type: shopify
simulation: false
store: your-store.myshopify.com
reads: [products, inventory]
```

The filename gives the connection its name. The default is `shopify`. Support named connections from day one: `dipper connect shopify --name outlet` creates `connections/outlet.yaml`, and `dipper query outlet --file shop.graphql` reads only that store. Names must be unique across connector types. Reusing a name for a different store or connector fails and leaves the original untouched. A person may edit the file or write it by hand. Running `dipper connect shopify` again offers to verify or replace the demo credential. Live connections require `--live` to reverify. It never silently overwrites a file, broadens access or changes accounts.

- Only demo credentials persist in protected storage. For live access, keep the verified identity there, bound to the workspace and connection. Until credentials can be isolated from routine processes, prompt for a live token on each command and discard it afterwards. Never put them in arguments, files in Git, logs, errors, routine input or AI context.
- A copied workspace needs its own authorization. Editing the domain cannot redirect an existing token. Validate the destination before sending credentials.
- For this trial, refuse write-capable credentials, missing or unverifiable permissions and unverified stores. Explain how to correct the problem. If secure storage is unavailable, stop. A failed setup leaves no usable partial connection and preserves any previous working setup.
- An unsupported connector name lists the supported choices. Dipper never downloads a connector or loads connector code from the workspace.

### 2. Query on demand

```sh
dipper query shopify --file queries/sales.graphql --from 2026-05-01 --to 2026-05-08
dipper query reorder-inputs --from 2026-05-01 --to 2026-05-08
```

Live sales require explicit access to orders. On a new connection, choose `dipper connect shopify --live --reads products,inventory,orders`. Reverify after any edit to `reads`. The default remains store details and inventory only.

The first command runs a read-only GraphQL query for seven complete store days. The second uses a shared definition in `queries/` that combines sales for the period with current availability. Both follow the [data spec](003-data.md). Try them against a simulated service before the private trial.

Recheck the account and permissions. For the reorder example, request only variant and location identifiers, display names, tracking status, available units and the quantities and dates needed to calculate sales and returns. Exclude customer names, addresses and contact details. Report the period, stock observation time, units and location coverage.

Return complete results directly. A failed page, expired token or incomplete response fails the query. Do not store the response or fall back to previous data. Persistent history is a separate, optional [sync](003-data.md#sync-when-history-matters).

### 3. Try a routine without placing an order

In the example shop, a routine runs the saved `reorder-inputs` query for the last 30 complete days and proposes additions to a separate local file connection. Connecting a store alone creates no routine. The shop owner chooses the routine and limits.

```text
$ dipper reorder
#1 v1 (place-order)
  Source: Example Shop (shopify, simulation), read 2026-05-31 10:42:00 UTC
  Query: reorder-inputs, revision 324ee281f301
  Period: 2026-05-01 through 2026-05-30 (America/Denver)
  Destination: orders.json (simulation)
  product: Blue mug, 12 oz
  quantity: 24
  Why: 30 sold in 30 days after returns, 6 available across 2 locations
  Expected: enough for about 30 days at that rate
Approve? y, n, or Enter to decide later:
```

The example shop replenishes one shared pool of stock. These rules belong to its routine:

- Calculate one quantity per variant across all active locations. Sum available units once per location. Use store-wide sales once, even when two locations sell the same variant. The example assumes stock can move between locations.
- Use orders placed in the last 30 complete calendar days in the store's time zone, ending at today's midnight. Count fulfilled units from non-cancelled, non-test orders, less units returned against those same sales by the time of the query. A refund alone is not a physical return. Do not add returns to inventory again.
- Suggest `max(0, net units sold − available units)`. Skip zero. For example, 34 fulfilled, 4 returned and 6 available across two locations (2 + 4) gives a proposal for 24.
- Skip untracked variants and explain why. If required quantities or location coverage are unknown, report the gap and make no suggestion for that variant. Never substitute zero.

The connector supplies the facts. The routine owns the 30-day target and the calculation.

Record the source account, query revision, period, observation time, destination and the facts shown to the approver, without saving the query result. Before approval, rerun the query. If the period, account, definition or facts behind the proposal changed, require a fresh proposal. If verification fails, make no change. A fingerprint covers the whole answer, so an edit anywhere in the selected data requires a fresh proposal. The time of reading can change. Running an unrelated query does not invalidate a proposal. The script is not rerun during approval.

Use the [existing proposal rules](001-routines.md). Over-limit proposals are blocked. Approval changes only the local file. No Shopify write or supplier message is possible through this connector.

### Outbound connectors later

An outbound connector describes supported actions, required permissions, what will be sent and how to check the outcome. The core decides whether a specific change may proceed. A connector cannot grant approval, relax a limit or replace the approved change.

Before a real write, recheck the account, permissions, limits and relevant data. Record the attempt first. If the outcome is uncertain, do not retry blindly. Block conflicting changes until the result is known. Real writes still depend on the safeguards in [the roadmap](../../ROADMAP.md#before-real-changes).

### Maintaining the library

Keep supported connectors under `connectors/<system>/` in this repository. Ship, test and version them with Dipper. System-specific vocabulary belongs there, outside the general core. Each connector documents its operations, permissions, data meanings, failure behaviour and how to test it with invented data.

Vendor the Shopify read pipeline selectively under `connectors/shopify/`. Reuse the product, inventory and order queries after narrowing them to the fields above. Port pagination, response parsing and error handling to Go and carry over the relevant test cases with invented data. Verify ownership and licensing, retain required notices and check for secrets before copying any material. Reimplement anything that cannot be published.

The connector ships in the Dipper binary. Leave behind the Python runtime, orchestration, warehouse loaders, private configuration and deployment tooling. Connecting and querying must work without a separate pipeline installation or access to a private repository.

**Proposed contribution policy:** eventually accept outside changes to connectors only. Maintainers review permissions, data handling, dependencies and tests before inclusion. Changes to core policy stay with maintainers. The [current contribution policy](../../README.md#develop) stays in effect until we publish a connector guide, shared checks and review rules.

## Not included

- Live purchases, Shopify writes, scheduled syncs or a general analytics model.
- A connector marketplace, runtime plugins or arbitrary workspace-supplied connectors.
- Migrating an entire previous platform or publishing any customer workspace.
- Claiming that local scripts are isolated. Use trusted routines only. Before the private trial, verify that routine processes cannot obtain the store credential, including through inherited access to its storage.

## Done when

1. On a clean install, a made-up shop connects through the CLI against a simulated Shopify service. Listing works offline. A hand-written file can be verified too.
2. Tests cover wrong store, missing permissions, write access, failed credential replacement and a copied workspace. A unique test token never appears in workspace files, command output, records or routine input.
3. A multi-page query produces the expected stock and sales without a persistent copy. Failing a later page blocks proposals and approvals.
4. The shop routine proposes the expected quantities. Tests cover blocked, rejected, stale and approved proposals. Only an approved proposal changes the pretend destination, once. The simulated service receives no writes.
5. The shop, café and builder file examples still pass offline. A clean public checkout builds and tests without private dependencies or credentials.
6. After those checks, use the same released CLI in a separate private workspace with authorized read-only access. Connect, query and compare a sample of stock and sales with the store for the same period. Record pass or fail privately. No customer data enters public tests or CI.
7. Connect two simulated stores in one workspace. Querying or replacing credentials for one leaves the other's settings and credentials untouched. A conflicting name cannot redirect a connection.
8. Changing stock, the source account or the saved query while a proposal waits blocks approval. Repeating an unchanged query does not.
9. A two-location fixture produces one proposal for 24. Cancelled orders and money-only refunds do not change it. Untracked variants and missing quantities produce explanations instead of orders.
10. The release binary connects and queries the simulated store on a machine without Python, a warehouse or a pipeline service.
