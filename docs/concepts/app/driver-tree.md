---
concept: driver-tree
area: app
status: draft
summary: "An app that shows how changes in contributing measures affect an outcome."
---

# Driver tree

An app that shows how changes in contributing measures affect an outcome.

## Shape

```yaml
kind: app
type: driver_tree
name: sales_driver_tree
in:
  metrics: [orders.net_revenue, orders.order_count, orders.net_revenue_per_order]
out:
  root:
    metric: orders.net_revenue
    operator: multiply
    drivers:
      - { metric: orders.order_count }
      - { metric: orders.net_revenue_per_order }
```

## Rules

The shared [app rules](app.md#rules) apply.

- Show actual values, comparisons and targets against a consistent period and filter scope. Reuse [metrics](../bi/metric.md) rather than redefining their calculations in the tree.
- Distinguish a checked arithmetic breakdown from an explanatory relationship. Show discrepancies and undefined ratios. Never imply causation from correlation.
- [Explore](exploration.md) any node with its filters intact. Label what-if inputs and sensitivity results as hypothetical; they never overwrite actuals.

## Open questions

- Where should reusable decompositions live, and how should interactions between drivers be attributed?
