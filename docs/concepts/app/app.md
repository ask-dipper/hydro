---
concept: app
area: app
status: draft
summary: "An interface where data comes in, people act on it, and data goes out."
---

# App

An interface where data comes in, people act on it, and data goes out.

A dashboard is an app that mostly shows data. A planning tool, a form and an approval queue are apps too. They differ in what they declare, not in kind.

## App types

Every app declares `kind: app` and a `type` that determines how people author and view its `out` section.

- [`dashboard`](dashboard.md): An app that arranges live measures, charts and controls in a typed layout.
- [`slides`](slides.md): An app that presents a sequence of pages combining narrative with live or captured results.
- [`spreadsheet`](spreadsheet.md): An app with a grid of cells for data, formulas and planning.
- [`analysis`](analysis.md): A notebook app that combines executable cells, explanations and results into a repeatable investigation.
- [`driver_tree`](driver-tree.md): An app that shows how changes in contributing measures affect an outcome.
- [`custom`](custom-app.md): An app whose author supplies the interface in code rather than a standard layout.

All six share data access, policies, actions, agent assistance, feedback, version history, sharing, scheduling and distribution through the same operations. [Exploration](exploration.md) is available across types and in chat. It is not a seventh type.

## Two ways to build an app

- **Governed path:** build a dashboard with a `layout` of [typed components](component.md). The platform validates the bindings and handles rendering, loading, errors and stale data.
- **Customize one part:** replace a block with a [composite or custom component](component.md#composition) while keeping the rest of the layout.
- **Escape hatch:** supply a complete custom page with `source`. The author controls the interaction and presentation, including how to show errors and stale data. The platform still validates the declared inputs and actions, but cannot verify that custom code displays the right numbers.

Both are `kind: app`. To replace the weekly sales dashboard below with a custom page, keep its name, inputs and permissions and set `type: custom` and replace its `out` block:

```yaml
out:
  source: ./weekly_sales/index.tsx
```

Changing the page grants no new access. The [custom code rules](#pages) apply even when the page calls the same actions as the standard layout.

## Parts

| Part | Includes |
|---|---|
| `in` | Metrics, datasets, [records](../data/editable-dataset.md) and values people enter |
| `actions` | Functions or operations a person can start |
| `out` | What the page shows, what people download, and whatever the actions write or send |

## Shape

An app that only shows data:

```yaml
kind: app
type: dashboard
name: weekly_sales
title: Weekly sales
in:
  metrics: [orders.net_revenue]
  inputs:
    dates: { dimension: orders.ordered_at, default: last_7_days }
out:
  layout:
    - { type: number, metric: orders.net_revenue }
    - { type: bar, metric: orders.net_revenue, by: orders.channel }
```

An app that also does something:

```yaml
kind: app
type: dashboard
name: promotion_planner
title: Promotion planner
in:
  metrics: [orders.net_revenue]
  records:
    plan: { dataset: promotion_plans }
  inputs:
    discount: { type: number, default: 10 }
actions:
  forecast:
    function: forecast_promotion
    with: { discount: "${{ inputs.discount }}" }
  save_plan:
    operation: record.update
    with:
      record: "${{ records.plan }}"
      values: { discount: "${{ inputs.discount }}" }
out:
  layout:
    - { type: line, data: actions.forecast.output }
    - { type: button, title: Save plan, action: save_plan }
```

## Rules

### Data and access

- Persist editable business data as records. The app definition holds presentation and bindings, not rows. The platform keeps [snapshots](exploration.md#snapshots) separately.
- `actions` is optional. `in` and `out` are required.
- An app declares every metric, [dataset](../data/dataset.md), [function](../work/function.md) and [operation](../kernel/operation.md) it uses. In a draft, an undeclared read works and the editor offers to add it. A draft never writes. Once published, it is refused.
- It acts as the person viewing it, limited to what it declared. Sharing an app never shares its data.
- It never receives [secrets](../kernel/secret.md). Outside systems are reached through functions.

### Actions

- Starting a function creates a [run](../work/run.md). [Policy](../kernel/policy.md) and [approval](../kernel/approval.md) apply as they do everywhere else.
- Opening or refreshing an app never starts a `write` or `external` action. Everything the app loads is limited to `read`, including code and child runs.
- Saving a record sends the version the person opened, so nobody silently overwrites someone else.
- What an action writes or sends is declared by its function. The app does not repeat it.
- Closing the page does not stop a run.

### Pages

- Standard types use typed structures and shared [components](component.md). A custom app supplies `source`. All follow the same access and action rules.
- The platform cannot tell whether custom code acted on a real press, so it asks for [confirmation](../kernel/confirmation.md) before anything that cannot be undone. Other writes, such as saving a record, go ahead.
- Until the person first clicks or types in the app, custom code can only read. After that it may save by itself, so autosave works.
- The platform, not the app, shows what was saved and offers undo.
- Custom code cannot contact other sites. It reaches only the platform.
- Custom code runs isolated from the platform's own pages and cannot read their session.
- Server-side work belongs in functions, so it can be used without the app.
- Everything an app reads and does is also available from the CLI.
- Preview, publishing and rollback follow the [change](../kernel/change.md) process.

## Not this

A function also takes data in and puts data out, but each run starts and ends. An app stays open for a person to work in, and starts runs as needed.

## Open questions

- Can apps be public, or open to people outside the workspace?
