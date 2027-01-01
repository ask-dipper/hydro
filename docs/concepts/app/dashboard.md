---
concept: dashboard
area: app
status: draft
summary: "An app that arranges live measures, charts and controls in a typed layout."
---

# Dashboard

An app that arranges live measures, charts and controls in a typed layout.

## Shape

```yaml
kind: app
type: dashboard
name: sales_dashboard
in:
  metrics: [orders.net_revenue]
out:
  layout:
    - { type: number, metric: orders.net_revenue }
    - { type: bar, metric: orders.net_revenue, by: orders.channel }
```

## Rules

The shared [app rules](app.md#rules) apply.

- Validate each [component](component.md) against the declared inputs and actions. Show the filters and data freshness behind each figure.
- A viewer can filter, drill into a chart or [explore](exploration.md) a result without changing the published layout or anyone else's view.
- Opening or refreshing a dashboard never presses a button or starts a write.

## Open questions

- How should authors choose which filters affect several charts?
