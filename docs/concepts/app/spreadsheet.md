---
concept: spreadsheet
area: app
status: draft
summary: "An app with a grid of cells for data, formulas and planning."
---

# Spreadsheet

An app with a grid of cells for data, formulas and planning.

## Shape

```yaml
kind: app
type: spreadsheet
name: sales_spreadsheet
in:
  metrics: [orders.net_revenue]
out:
  sheets:
    - name: plan
      cells:
        A1: { metric: orders.net_revenue }
        B1: { formula: "=A1*1.1" }
```

## Rules

The shared [app rules](app.md#rules) apply.

- Distinguish query results, formulas and editable inputs. Show dependencies and flag cycles instead of silently using an old value.
- Recalculation is read-only. Editing a scenario never changes source data. Persist shared business inputs through [editable records](../data/editable-dataset.md) with their normal conflict checks.
- [Explore](exploration.md) the sources of a calculated cell where available. Do not expose hidden inputs through formulas or cached values.

## Open questions

- Which formulas and import formats should the first version support?
