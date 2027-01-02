# Fulfillment and payments

> **Historical reference.** The commerce models moved out of Hydro to [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md). Nothing here runs in this repository.

These facts extend the [Shopify model](shopify-model.md). They cover what shipped, from where, and how money moved. Neither replaces sales.

## Facts

| Fact | One row per | Use it for |
| --- | --- | --- |
| fact_unit_fulfillment | Order line and shipment line, plus one row for units never shipped | Units and merchandise value by fulfilling location |
| fact_fulfillments | Shipment, in any status | Shipment counts and time to ship or deliver |
| fact_payments | Non-test transaction, in any status | Money collected and refunded by gateway |

Never join these facts to each other or to sales rows. Group each one first. All three exclude test orders.

## Unit split

- Only a shipment with status SUCCESS counts as fulfilled. Canceled and failed shipments stay visible in fact_fulfillments with zero units.
- Unfulfilled units are ordered units minus shipped units. This includes units removed or refunded before shipping and units on canceled orders. `units_reported_open` is Shopify's own count of units not yet fulfilled.
- A later return does not undo a shipment. Gift card lines are left out.
- Value is sales before refunds: selling price minus promotions, before tax and shipping. It is shared by unit. Each piece is the difference between rounded running totals, so the pieces add up to the line exactly.
- A missing shipment location is `unknown`. Units that never shipped use the separate `unfulfilled` key.

Value is null, never zero, when it cannot be shared safely. `allocation_status` gives the reason: `invalid_units`, `over_shipped`, `missing_sales` or `sales_units_differ`. Cube withholds a fulfilled or unfulfilled total when any included row has no value.

An order shipped from two locations counts once in each. Order counts therefore do not add up across locations.

## Payments

- Collected is successful SALE and CAPTURE. Refunded is successful REFUND. Net collected is the difference, on the payment date.
- Authorizations and voids are separate and never count as money collected. Pending, failed and suggested transactions count as rows with zero amounts.
- CHANGE is kept separate and not subtracted. Shopify does not document whether a cash SALE already excludes change, so check this against a store with cash sales before publishing cash totals.
- Amounts use the shop currency. Always group by currency.
- A payment refund does not identify returned goods. Use sales events for returns.

## Proof

The synthetic fixture checks exact rows for split shipments, a canceled shipment, an unknown location, over-shipping, mismatched units, uneven cents, failed and pending payments, test transactions and local dates. It proves our rules, not the behavior of a real store or Snowflake.
