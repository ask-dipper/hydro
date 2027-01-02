---
concept: metric
area: bi
status: draft
summary: "A governed calculation that gives one agreed meaning to a business number."
---

# Metric

A governed calculation that gives one agreed meaning to a business number.

## Shape

A metric is owned by a [cube](cube.md) and declared under its `measures`. It is referred to as `orders.net_revenue`. The full address is `metric/orders.net_revenue`.

```yaml
measures:
  - name: net_revenue
    title: Net revenue
    description: Sales after discounts and refunds, before tax.
    sql: net_amount
    type: sum
    format: currency
    currency: USD
```

A metric can also combine others:

```yaml
  - name: average_order_value
    sql: "1.0 * {net_revenue} / NULLIF({order_count}, 0)"
    type: number
    format: currency
    currency: USD
```

## Rules

- A metric belongs to one cube. It has no file of its own.
- A metric is a calculation, not a column. `net_amount` is a column; the sum of `net_amount` is a metric.
- Ratios are calculated after grouping. They are never averages of ratios.
- The same metric, filters and time range give the same answer in every interface, for the same access and data versions.
- A query may use [dimensions](dimension.md) from the metric's own cube and those reached through its [joins](cube.md#joins). Anything else could count a row twice and is refused.
- A metric that combines others can be grouped only by dimensions they all share.
- Every result can show its definition, source [publications](../data/publication.md), freshness and commit.
- A number calculated outside a metric is labeled as ungoverned.
- Changing a calculation is a [change](../kernel/change.md) that lists affected apps, routines and functions.

The [Shopify commerce contract](../../architecture/shopify-model.md) defines proposed sales measures. Its offline reference calculations are ungoverned until bound to a verified cube publication.

## Test measure

**Removed from Hydro** with `metric.query`. Kept as a record of the contract.

`orders.subtotal` sums the current shop-currency subtotal of non-cancelled test orders by processing day. Discounts and returns are reflected in the source amount. It is not net revenue. Hiding price, currency, cancellation or processing time makes this measure unavailable. An explicit channel filter also needs the channel column. The [comparison](query.md#terminal-comparison) uses exact decimals, not floating-point amounts.

## Published record sums

Cube-compiled record metrics moved to [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md). Hydro retains [`record.total`](../data/editable-dataset.md#checking-a-copy-against-live-saves) for verified operational record copy totals.

## Example

Two orders of $100 and $20 have three line items and one. Net revenue is $120. Grouping it by item category is refused, because each order has many items. To answer that question, define a metric on the line items cube.

## Open questions

- Must a metric be certified by its owner before it counts as governed?
