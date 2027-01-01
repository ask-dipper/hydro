---
concept: exploration
area: app
status: draft
summary: "A temporary investigation of a result in an app or conversation without editing its source."
---

# Exploration

A temporary investigation of a result in an app or conversation without editing its source.

## Shape

Example working view, not a published definition:

```yaml
source: orders.net_revenue
group_by: orders.channel
compare: previous_quarter
view: chart
```

## Rules

- Start from an inline result in a [conversation](../agent/conversation.md) or a bound result in any [app](app.md). No saved app or separate exploration object is required.
- Carry the source, version, filters, date range and metric definitions into a private working view. The person and agent can both change that view. Keep its current state available through the CLI and agent tools.
- Switch between chart, table and pivot, adjust filters and dimensions, compare periods or inspect permitted underlying rows. Explain when a result cannot support an operation. Inspecting raw SQL or data never bypasses access checks.
- Start with governed metrics. Offer [raw queries](../data/raw-query.md) only with explicit access and code only in a [sandbox](../work/sandbox.md). Label custom calculations separately from published metrics.
- Return a result inline or take it into a compatible app with its logic and dependencies. Recheck permissions at the destination. If a calculation cannot transfer, explain what is missing rather than silently substituting a static image.
- For example, explore a revenue chart in chat, exclude one channel and compare quarters. Add the comparison to a slide draft. The original chart is unchanged and the slide contains neither the conversation nor the author's credentials.

## Saving and sharing

- Saving is optional. Save the question as a [query](../bi/query.md), its presentation as a [component](component.md), or the investigation as an [analysis](analysis.md). Start a draft [change](../kernel/change.md) rather than publishing automatically.
- **Link** follows the referenced definition's published version. Validate dependents before publishing changes. Existing runs and authorized routines keep their pinned versions until the usual update rules allow a switch.
- **Copy** creates an independent definition. Show which dependencies are still linked: copying a chart leaves its query linked unless the query is copied too. Neither operation copies permissions.
- Sharing an app, component or query grants no access to underlying data, functions or private conversations. Check each viewer's permissions. A person can reuse a chart from chat without sharing the chat.

### Snapshots

- Live results refresh under current access. Capture a result or freeze an entire app's results without creating another object kind. Pin presentation, sources, versions, filters, resolved dates and capture times. Store values outside definitions. Never silently mix live results into a frozen app. If any required result cannot be captured, report it and leave the previous version intact.
- Recheck current access to the captured content on every view, including row and column restrictions. Withhold a result if access to everything it contains cannot be established. Never substitute newly queried numbers for a withheld snapshot.
- Capturing or opening a snapshot never runs a write or outside action. Refreshing produces a separate result; it cannot overwrite the original capture.

## Acceptance scenario

Save a private chat's revenue query and chart. Link the chart in a dashboard, copy it into another app and freeze a board deck. Publish a new chart title: only the linked chart follows it. A weekly [routine](../work/routine.md) can run a function that reads the query and distributes a report under normal action rules. Correcting the source data changes the next report, not the frozen deck. Revoking a viewer's access hides the affected results even in the deck.

## Open questions

- How long should captures be retained, and who may delete them?
