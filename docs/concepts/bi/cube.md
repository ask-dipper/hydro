---
concept: cube
area: bi
status: draft
summary: "The business meaning of one dataset: its metrics, dimensions and joins, in one file."
---

# Cube

The business meaning of one dataset: its metrics, dimensions and joins, in one file.

A [dataset](../data/dataset.md) says what the rows are. A cube says what they mean.

## Shape

A cube is written in Cube's own YAML format, not one of ours. The [tool stack](../../architecture/tool-stack.md#metrics) covers how it runs.

```yaml
cubes:
  - name: orders
    title: Orders
    description: Sales orders, one row for each order placed.
    sql_table: orders
    meta:
      owner: group/finance

    joins:
      - name: customers
        alias: customer
        relationship: many_to_one
        sql: "{CUBE}.customer_id = {customer}.customer_id"

    dimensions:
      - name: order_id
        sql: order_id
        type: string
        primary_key: true
      - name: ordered_at
        sql: ordered_at
        type: time
      - name: channel
        title: Sales channel
        sql: channel
        type: string

    measures:
      - name: net_revenue
        title: Net revenue
        description: Sales after discounts and refunds, before tax.
        sql: net_amount
        type: sum
        format: currency
        currency: USD
      - name: order_count
        type: count
```

Each entry under `measures` is a [metric](metric.md). Each entry under `dimensions` is a [dimension](dimension.md).

## Joins

- A join goes from many rows to one, so `relationship` is always `many_to_one`. It must match the other dataset's whole grain, so it can never repeat a row.
- Its `alias` appears in the path, as in `orders.customer.region`. Two joins to the same cube have different aliases, so no path is ambiguous.
- A row with no match is kept and shown as unmatched.
- Joins to a dataset with [repeated rows](../data/dataset.md#rules) are refused.

- A join also describes a navigable relationship. From an order, follow its customer link. From a customer, list matching orders with a separate filtered query. This does not permit a reverse join when calculating metrics.
- Apply access rules on both sides. A hidden customer looks like no match, and a reverse lookup must not reveal hidden orders or include them in counts.

## Rules

- A cube reads one dataset, named in `sql_table`. Reshaping data belongs in a [pipeline](../data/pipeline.md).
- A cube owns its metrics, dimensions and joins. They are declared nowhere else, and their addresses include its name, such as `metric/orders.net_revenue`.
- One file declares one cube. Its address is `cube/orders`.
- The primary key is the dataset's grain.
- `meta.owner` names the owner. Metrics and dimensions have the same owner unless their own `meta.owner` says otherwise.
- The `sql` of a member may use only its own dataset's columns and members it can reach through joins. It cannot contain a query.
- A cube is plain YAML. Templates and code are refused, so its references can always be read.
- A cube never sets access rules. Those come from [groups](../kernel/group.md) and [policies](../kernel/policy.md).
- Hiding a dataset column hides every member that reads it.
- A cube is a [definition](../kernel/definition.md). It is edited, checked and published through a [change](../kernel/change.md).

## Test model

Cube semantic modeling, dialect proofs, and BI query execution moved out of Hydro to [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md).

## Open questions

- Can a dataset have more than one cube?
