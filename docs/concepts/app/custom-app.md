---
concept: custom-app
area: app
status: draft
summary: "An app whose author supplies the interface in code rather than a standard layout."
---

# Custom app

An app whose author supplies the interface in code rather than a standard layout.

## Shape

```yaml
kind: app
type: custom
name: sales_custom
in:
  metrics: [orders.net_revenue]
out:
  source: ./sales/index.tsx
```

## Rules

The shared [app rules](app.md#rules) apply.

- Build frontend dependencies separately from platform code. They run inside the same isolated frame as the app and have no additional access.
- The author controls rendering and interactions. Use the platform client to read declared data, invoke declared actions, reuse standard [components](component.md) and open [exploration](exploration.md) for a typed result.
- The [custom code rules](app.md#pages) apply even when rendering a standard component. No direct connection to outside systems, platform session or secrets is available.
- A chart drawn entirely in custom code needs an explicit source binding for the platform to offer data exploration. The platform cannot infer meaning from pixels.

## Open questions

- How should a custom interface expose its current selection to the built-in agent?
