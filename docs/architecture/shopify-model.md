# Shopify to commerce

Commerce dbt models and Cube semantic definitions moved out of Hydro to [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md). This document is retained as a historical domain reference.

## Boundaries

- Bronze: raw ingestion owns source rows, receipts and cutoffs (in Dipper). Current snapshots cannot prove historical attributes.
- Silver: only this model layer reads Bronze directly. Normalize Shopify identifiers, money, times, agreement events, lines, refunds and allocations. Preserve source keys and distinguish unknown from zero. Test source keys and child links before joining. Keep both shop and presentment amounts. Never add unlike currencies.
- Gold: use literal dbt references to Silver or Gold only. Build reusable commerce facts and shared dimensions, independent of connector. Core covers orders, lines, customers, products, discounts and refunds. Enable costs, inventory, traffic and cohorts independently.
- Semantic: [Cube](../concepts/bi/cube.md) defines measures, permitted join paths and cardinalities. Workspace policy selects named defaults alongside source-compatible measures. Analysts request measures and dimensions. Dipper checks permissions, freshness and reconciliation before presenting a verified result.

## Silver entities

All keys are scoped to one shop within a connection. Silver is private, including the normalized email projection, which is compiled only for email-first matching.

| Model | Grain and contract |
| --- | --- |
| shopify_orders | One header per order. Preserve eligibility flags and shop-local purchase date. |
| shopify_order_lines | One line per order. Keep original and current quantities, as-sold title and original selling price. Never infer historical list price. |
| shopify_sales | One agreement sale. Keep every line type and signed quantity. Subtract matching-currency tax once. |
| shopify_refunds | One refund per order. Sum its adjustments before joining. Never add adjustments to the header refund as separate sales. |
| shopify_discount_allocations | One application, target kind, target and position per order. Separate shipping from merchandise. Include automatic discounts without codes. |
| shopify_customers | One current account. No guest identity guessing. |
| shopify_products | One current product, sold or unsold. |
| shopify_variants | One variant, with inventory item link and current price currencies. |
| shopify_inventory | One current item and location. Keep committed units in undamaged on-hand stock. Preserve missing quantities and costs. |
| shopify_costs | One product sale, including reversals. Only use a closed-day cost for the same shop, sale and currency. A recorded zero differs from no match. |

Two private helpers resolve customer keys and prepare reportable events. `sales_events` joins Silver orders, lines, agreement sales and refund headers. Exclude test orders there and keep product, shipping and adjustment events. Retain source signs in Silver. Keep one-to-many allocations and current catalog prices out of the event join.

## Star contract

Scope every source key by shop and source connection. Use stable commerce keys with source lineage. A fact joins many-to-one to each applicable dimension. Include an unknown member for unresolved keys and disclose its share. Never join two unaggregated fact sets on order, customer or day.

| Fact | One row per | Rules |
| --- | --- | --- |
| Order | Order | Processed shop-local date. Include pending, unpaid and canceled orders for source comparison, with reversals separately. Exclude test and deleted orders. |
| Order line | Order and line | Original quantity, as-sold title, product, variant and recorded selling price. No current quantity for original sales. |
| Sales event | Agreement sale | Separate positive charges, deductions and credits. Exclude fees and gift cards from the merchandise waterfall. Use order processing time for original sales and event time for edits. Preserve the original purchase date separately. |
| Refund | Refund and component key | Separate merchandise, shipping, adjustments and tax. Link to agreement events; never subtract both representations. Use processed reversal date by default. |
| Return | Physical return line event | Require physical evidence. A price adjustment reduces net sales without a returned unit. Link an exchange return and replacement sale to the original purchase; no new acquisition. |
| Payment | Transaction | Track status and tender independently of sales. A payment refund alone does not identify returned merchandise. |
| Allocation | Order, application index, target kind, target ID and allocation position | Separate line and shipping savings. Join codes redeemed on orders, not a catalog of issued codes. |
| Inventory | Snapshot time, variant and location | Distinguish available, committed, incoming, damaged and on hand. Never sum stock across dates. |
| Traffic | Source report period and full segment key | Use completed checkout sessions divided by eligible sessions for conversion. Never join sessions directly to orders. |

Dimensions: date (purchase, event and observation roles), customer, product, variant, location, channel (acquisition and order roles), promotion and campaign. Product is the default ranking level. Keep immutable as-sold fields separate from current catalog joins. Add history only from dated evidence. Avoid exposing emails as join keys. Resolve identities inside the privileged boundary, keep ID lineage and apply column and row policies before aggregation.

For email-first identity group matching account emails within a shop. Attach guests by unique email match only. Keep ambiguous and unidentified orders in sales without inventing customers. The first paid non-canceled purchase establishes acquisition even after a full refund. Count lifetime net value per resolved customer, then aggregate customers. Credit each order to the last known non-direct visit; label incomplete journeys. Acquisition cohorts retain the first order's channel for all subsequent revenue.

## Calculations and verification

Use exact fixed-scale amounts per currency. Group first, then divide. No denominator means no rate. Selling price is merchandise before promotions. List gross requires historical list prices for every included sale. Never backfill from today's catalog.

- Markdown = list gross minus selling price. Merchandise promotions include automatic and code savings, not shipping. Pre-refund sales = selling price minus promotions.
- Net sales = pre-refund sales minus merchandise returns and price adjustments. Net revenue = net sales plus shipping after shipping discounts and refunds. Neither includes tax. Refunds affect the reversal period by default; also support a purchase-period retained-value view.
- Promotional rate = promotions / selling price. Markdown rate = markdown / list gross. All-reductions rate = (list gross minus pre-refund sales) / list gross. Keep the source selling-price gross alongside any list-price default.
- Return rates by purchase cohort: physical units returned / units sold (default), returned merchandise value / pre-refund sales, distinct orders with returns / orders. Always expose the observation cutoff.
- Credit stacked codes proportionally to actual savings. Rank bundles as sold by default. A separate component view allocates by standalone value at sale. Use stable residual rounding, preserve signed totals, never combine both views. Missing weights leave value unallocated. Attribution does not establish causation.
- Match historical costs by shop, sale and currency. Show row and value coverage. Incomplete costs mean no complete gross profit. Inventory value uses undamaged on-hand units including committed stock, at dated unit cost.
- Use shop currency and local days. Support Sunday and Monday week starts. Fiscal 4-5-4, 4-4-5 and 5-4-4 require a calendar anchor and explicit leap-week rules before use.
- Display each available metric through its own cutoff. Defer ratios until sources cover the same window. Compare closed periods under identical definitions. Record signed differences. Exact matches need no tolerance. Accept a nonzero difference only within an approved absolute or relative bound; without one mark it unverified. A zero reference admits only the absolute bound.

## First sales star

The dbt Core and Cube commerce starter moved to [Dipper](https://github.com/ask-dipper/dipper). Key tables in the model contract:

- `fact_sales`: one product, shipping or adjustment event per shop and sale ID. Keep purchase and event dates, as-sold title and currency. Always group by currency. Shipping is its own event, not attributed to products. Financial returns do not prove receipt of a physical item.
- `dim_product`: current product title and type, including unsold and unresolved keys. `dim_customer`: account resolution state including accounts without orders. `dim_channel`: order source, not acquisition attribution. `dim_date`: independent daily spine from 2000 through 2099. Use the Sunday nearest February 1 as the start of the reference fiscal year, labeled by start year. Show Sunday and Monday weeks, Gregorian months and quarters, and separate 4-5-4, 4-4-5 and 5-4-4 periods. Week 53 belongs to period 12. Comparable dates match prior fiscal week and weekday, with no match for the extra week. Confirm the workspace anchor and pattern before official fiscal reporting.
- A missing agreement, orphaned sale, repeated match or changed amount must not silently pass. No code catalog or allocation joins enter this grain. A missing product or customer retains the fact. Conservation does not prove raw completeness, deletion coverage or agreement with external reports.

## Revenue dates

Default to event day for period performance. Original order sales use the order's processed date. A refund agreement uses the refund's processed date, falling back to agreement time if missing. Edits and return agreements use agreement time. This is not a payment settlement report.

Use the same net revenue measure with `dim_date` for event periods or `purchase_date` for retained order value. Both join to one calendar. In the second view group by original order processing date, then cap `fact_sales.event_day` at the observation cutoff. Do not restrict event dates to the purchase period: that would hide later reversals. Use a common follow-up window when comparing cohorts. This reconstructs event time from current evidence, not what was known before late corrections. A customer's acquisition date is a third concept, separate from an individual order's purchase date.

## Customer access and history

Keep account counts and acquisition month, selling channel and marketing channel in the ordinary customer dimension. Preserve customers without sales and orders without resolved customers. Acquisition is the first qualifying purchase in available history. Do not claim lifetime acquisition for a partial backfill. A guest linked to a single account keeps its own checkout contact.

The default dbt build omits the restricted models. Only an authorized private build may enable `customer_private`. In the disposable proof a separate schema holds the one-to-one contact dimension, account links, checkout contacts and tag bridges. Match the default address by shop, account, address ID and default flag. A merged identity has no unambiguous contact. Leave its contact fields null and preserve the individual accounts under a separate permission. Reject duplicated addresses before either schema publishes.

For purchase segments use `order_identity.purchase_tag_state` and `bridge_purchase_tag`. If enabled, `customer_tag_history` takes exact purchase snapshots keyed by shop, order, account and observation instant from `raw_customer_history.order_tags`. One null tag marks a confirmed empty set. Without a matching snapshot return unknown, even if current tags exist. Shopify's current snapshot does not supply this history. For current segments use `bridge_customer_tag`. Filter with EXISTS on the full key to count a sale once. Never export free-form tags through the standard reader.

The proof exercises PostgreSQL permissions using synthetic contacts. This does not implement audited Dipper contact access, exports or agent delegation. Keep private data outside the shared Cube schema and cache. Before live access enforce the [personal data rules](../SECURITY.md#personal-data-and-privileged-analytics).

## Order and return facts

Use the [offline installer](commerce-install.md) to copy the editable dbt project and Cube YAML. These are separate grains. Compare aggregates at a shared grain, never a direct join between unaggregated facts.

| Fact | Grain and use |
| --- | --- |
| `fact_orders` | One non-test order, including canceled and unpaid orders. Header totals can include tax. |
| `fact_order_lines` | One order line with ordered units, as-sold title and SKU. No shipment or refund multiplication. |
| `fact_refunds` | One refund header. Use the processed date, then linked agreement time. If neither exists, retain the undated amount. Never deduct this money from sales a second time. |
| `fact_refund_components` | One refund part: merchandise, shipping, duty or signed adjustment. Missing or mixed-currency tax stays unknown. An exchange can reverse merchandise without a cash payout. |
| `fact_returns` | One Shopify return ID linked by order agreements or refund headers. Count it once regardless of how many links exist. First agreement day is not receipt day. The connector cannot establish physical returned units or an exhaustive return count. Withhold the physical-unit return rate. |

See also [payments and fulfillment splits](logistics.md), [daily inventory and traffic](traffic.md) and [collections and variant options](catalog.md). The disposable proof installs a fresh starter, adds two option joins to the installed Cube model and runs that copy with synthetic test fixtures. It never executes user-supplied workspace code.

## Standard dimensions

The standard build requires no workspace mapping tables. Distribute it as [editable workspace source](../concepts/kernel/package.md#source-ownership). The files in this platform checkout are the reference implementation and proof fixtures. A workspace owns its installed dbt SQL, tests and Cube YAML. See the [taxonomy and upstream update scenario](../concepts/kernel/package.md#a-workspace-adds-a-taxonomy). Keep external classifications in separately ingested, normalized and tested Gold dimensions. Join by a scoped unique key (for example, shop and SKU via variant), never by mutating the sales fact or assuming SKU identifies one variant. Prove no lost or repeated events before enabling an extension.

- Product includes current vendor, category and type. Variant uses variant ID, with SKU as a grouping attribute. No workspace-specific option names.
- `dim_channel` is the selling channel. Marketing uses the last known non-direct endpoint within seven days. Direct requires reliable history. Acquisition is the earliest non-canceled purchase with evidence of successful positive sale or capture, even after refund. Campaign names are observed UTM labels keyed by visit, not verified cross-platform campaign IDs. Incomplete journeys limit attribution.
- Selling location on sales does not imply fulfillment location. Current inventory and redeemed discount allocations have their own facts. Never join them directly to sales. Sum only confirmed online stock and disclose unverified levels. Promotion labels fall back to the redeemed code. No issued-code catalog, private contacts or workspace taxonomy are needed.

## Financial waterfall

Gold stores nonnegative components. Cube subtracts deductions and adds credits. Only computed balances can be negative. Reconcile each row to the [Shopify sale](https://shopify.dev/docs/api/admin-graphql/latest/interfaces/Sale) amount less tax. Keep positive corrections to returns separate. A negative product update or adjustment reduces sales. Validate classification against independent reporting before release.

- List gross minus markdowns equals selling-price gross. Optional `raw_pricing.sale_list_prices` provides one historical, pre-tax extended list amount per shop, sale and currency. Enable `sale_list_prices` only with dated evidence. Missing evidence suppresses list gross, markdowns and total discount rate for the group.
- Selling-price gross minus pre-tax promotional savings equals sales before refunds. Subtract product returns and sales adjustments, then add sales credits for net sales. The original Cube merchandise measure aliases net sales.
- Shipping charges minus shipping discounts and refunds plus shipping credits equals net shipping. Add to net sales for net revenue. Keep tax charged and reversed separate.
- Net sales minus cost of goods sold plus reversed costs equals gross profit. Missing sale costs suppress total cost and gross profit; never replace missing amounts with zero.

## Release gates

A current-category change updates the product dimension and affected caches, not sales facts. A revised event restates affected periods and downstream aggregates. Identity changes also restate cohorts. Track dependencies and version publications together. Materialize wide tables only for measured needs.

Prove independent totals survive each allowed join, including an order with three lines and two codes. Reject unsupported dimension paths. Check that a return and replacement of 80 and 100 yield a net increase of 20. Reconcile a closed day before enabling any governed measure. Re-run after late updates. Reference arithmetic tests alone do not clear these gates.
