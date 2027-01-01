---
concept: slides
area: app
status: draft
summary: "An app that presents a sequence of pages combining narrative with live or captured results."
---

# Slides

An app that presents a sequence of pages combining narrative with live or captured results.

## Shape

```yaml
kind: app
type: slides
name: sales_slides
in:
  metrics: [orders.net_revenue]
out:
  pages:
    - title: Sales review
      blocks:
        - { type: number, metric: orders.net_revenue, mode: live }
```

## Rules

The shared [app rules](app.md#rules) apply.

- Label each result as live or captured. Show the capture time and source version for a snapshot. Refreshing a live chart never replaces a snapshot.
- Live results run as the viewer. Recheck access before showing captured data too. Sharing a deck never grants access to its sources.
- [Exploring](exploration.md) a snapshot starts from the captured result. If new data is needed, make the switch to live data explicit and keep the original slide intact.

## Open questions

- Should a presenter be able to freeze all live results for one presentation?
