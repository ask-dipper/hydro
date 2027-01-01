---
concept: dimension
area: bi
status: draft
summary: "A governed qualitative field of a dataset, used to group or filter."
---

# Dimension

A governed qualitative field of a dataset, used to group or filter.

## Shape

A dimension is owned by a [cube](cube.md) and declared under its `dimensions`. It is referred to as `orders.channel`. The full address is `dimension/orders.channel`.

```yaml
dimensions:
  - name: channel
    title: Sales channel
    description: Where the order was placed.
    sql: channel
    type: string
    meta:
      values: [online, retail, wholesale]
```

## Rules

- A dimension belongs to one cube. Cubes that share a business concept join to one cube that defines it.
- Dimensions of a joined cube are reached by path, such as `orders.customer.region`. [Joins](cube.md#joins) are declared in the cube.
- It is a column or an expression over one row, never an aggregate.
- Time is a dimension. It can be grouped by day, week, month, quarter or year using the workspace's calendar.
- Known values may be listed in `meta.values`. Values outside the list are reported, not dropped.
- A dimension on a sensitive column is sensitive too.

## Open questions

- Are historical values needed, such as the region a customer was in when they ordered?
