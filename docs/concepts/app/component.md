---
concept: component
area: app
status: draft
summary: "A reusable block that displays data, takes input or starts an action in an app or conversation."
---

# Component

A reusable block that displays data, takes input or starts an action in an app or conversation.

## Shape

```yaml
type: bar
title: Revenue by channel
metric: orders.net_revenue
by: orders.channel
```

To save a chart independently, give it a name and reference a [query](../bi/query.md):

```yaml
kind: component
name: revenue_by_channel_chart
type: bar
query: query/monthly_revenue_by_channel
stacked: true
```

An app can use `{ ref: component/revenue_by_channel_chart }` wherever that chart fits, or define it inline. Only the independently saved version has an address. [Link or copy](exploration.md#saving-and-sharing) without giving the component any extra access.

## Composition

| Form | Defined by |
|---|---|
| Standard | A built-in type such as a chart, table or picker |
| Composite | A typed layout of other components, with named bindings and no code |
| Custom | Workspace code that implements the same typed input and output contract |

For example, a business can replace a standard customer picker with a custom one showing loyalty status:

```yaml
kind: component
name: customer_picker
type: custom
source: ./customer_picker/index.tsx
input:
  type: object
  properties:
    region: { type: string }
output:
  type: object
  properties:
    customer: { ref: dataset/customers }
uses: [dataset/customers]
```

A composite can use that picker alongside a standard table. This layout binds the selected customer to a declared input of a second component:

```yaml
layout:
  - id: selected
    ref: component/customer_picker
    with: { region: west }
  - ref: component/customer_orders
    with: { customer: "${{ selected.customer }}" }
```

- Discover and reuse all three forms through the same component library. A [package](../kernel/package.md) can include configured standard components, composites, custom source and their dependencies. Publish them like other definitions.
- Validate binding types and required inputs before publication. Reject circular composition and binding loops. Until a selection exists, wait rather than treating a missing filter as “all customers”. Check outputs at runtime, including access to selected rows.
- A compatible component can appear in any app type, an inline conversation result, a [generated form](#generated-interfaces) or an [inbox](../kernel/inbox.md) request. Provide a standard input path for callers without a graphical interface.
- Keep temporary selection and display state in components. Persist business data as records and put durable work in functions.

## Rules

- Standard components come from a fixed library. Each has a typed schema, so people and agents can edit it safely.
- In an [app](app.md), a component uses only declared data and actions. In a [conversation](../agent/conversation.md#inline-results), it uses the permitted result and the viewer's current access.
- Reuse a component across compatible surfaces with its typed bindings, filters and formatting. A chart moved from a notebook into a dashboard or slide still uses the same metric. A custom app can use the same library without gaining extra authority.
- A table can offer [matching functions](../work/function.md#discovering-functions) for a selected row, fill the matching input from its full grain and ask for the remaining inputs. An aggregate without a single row key cannot supply a row reference.
- It shows [metrics](../bi/metric.md) and [dimensions](../bi/dimension.md), an action's output, or a saved query. Only raw queries carry the ungoverned query label.
- Each component handles loading, empty, error and stale states.
- A table or form can edit [records](../data/editable-dataset.md). If someone else saved first, it shows both versions.
- Before an action that [cannot be undone](../kernel/operation.md#undo), the platform says what will happen, using the real action and target. A button titled "Refresh" cannot hide a refund. After any other, it offers undo.
- The data behind any component can be read from the CLI.

## Generated interfaces

Every [function](../work/function.md) is usable without a hand-built app. The same renderer handles typed [operations](../kernel/operation.md) and [requests for information](../work/input.md). A generated form is not a new definition or app type.

### Inputs

| Schema | Default control |
|---|---|
| Text, long text | Field or text area |
| Number, currency | Numeric field with the declared units |
| Boolean, enum | Checkbox, dropdown or radio buttons |
| Date | Date picker |
| Row, person or group reference | Searchable picker showing only permitted matches |
| File | Uploader |
| Array, object | Repeatable fields or a nested form |

- Show required fields, defaults, constraints and validation errors. Prefill a selected row using its full key. Use [eligibility](../work/function.md#eligibility) to show current limits where available.
- Offer the form on a function page, from a table row, in an app or conversation, and for a waiting request in the inbox. The interactive CLI prompts for missing required fields. Noninteractive calls return structured validation errors instead of waiting for input. The API and agent tools use the same schema.
- Authors may add optional presentation hints beside the schema. For example, these hints display an integer number of cents as dollars without changing the value passed to the function:

```yaml
ui:
  amount_cents:
    format: currency
    currency: USD
    unit: cents
    help: Enter the amount to return.
  reason: { component: radio }
  notify_customer: { label: Email the customer }
```

- Hints cannot change types, constraints, defaults or permissions. A custom app may replace the form, not the server's validation. Opening a form never submits it. The platform shows the actual target, effect and required decisions, regardless of presentation. Answering an input request never grants approval.

### Outputs

Render a single number as a number card, records as an interactive table, a declared time series as a chart, formatted text as a document, files as previews or downloads, and objects as labeled fields. Show run progress for ongoing work and a reason and recovery options for failures. Preserve the typed result for [exploration](exploration.md) and reuse. Never infer a time series just because two columns look like dates and numbers.

### Acceptance scenario

Open a refund from an order row without building an app. The form fills the order key, shows a $120 limit and asks for the remaining fields. Entering $100 supplies exactly 10000 cents. A $121 request fails even if a caller bypasses the form. Changing the button label cannot hide the refund or bypass any required confirmation.

## Progressive customization

- Replace a standard control with a compatible composite or custom implementation without rewriting its consumers. A change that needs new data or actions must show the new requirements and explicitly update the host's declarations.
- Apply the [custom code rules](app.md#pages) wherever custom code runs, including inside a nested composite. Access is limited by the viewer, host and every enclosing component. No direct network, secret or session access. A click elsewhere in the host does not activate the custom component.
- A custom output is data, not proof of a person's intent. Passing it through a standard component cannot bypass confirmation for an irreversible action initiated by custom code. Only the platform renders and accepts trusted decisions.

### Acceptance scenario

Install the customer picker in two dashboards. Replace just one standard picker and leave its table binding unchanged. A forged customer key reveals no rows. An attempted refund on selection cannot execute without the required confirmation. The other dashboard remains unchanged.

## Open questions

- How should the library show which surfaces support a component before someone embeds it?
