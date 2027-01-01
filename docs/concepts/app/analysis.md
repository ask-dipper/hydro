---
concept: analysis
area: app
status: draft
summary: "A notebook app that combines executable cells, explanations and results into a repeatable investigation."
---

# Analysis

A notebook app that combines executable cells, explanations and results into a repeatable investigation.

## Shape

```yaml
kind: app
type: analysis
name: sales_analysis
in:
  metrics: [orders.net_revenue]
out:
  cells:
    - { id: sales, type: metric, metric: orders.net_revenue }
    - { id: compare, type: code, source: ./compare.py, needs: [sales] }
    - { id: trend, type: line, data: compare.output }
```

## Rules

The shared [app rules](app.md#rules) apply.

- Cells can contain prose, inputs, governed queries, SQL, code, model prompts, charts, tables or function calls. Run code in a [sandbox](../work/sandbox.md). [Raw SQL](../data/raw-query.md) requires its own permission.
- Record dependencies, inputs and source versions. Changing a cell marks dependent outputs stale. A fresh run follows dependencies without relying on hidden state from earlier executions.
- Opening the notebook shows permitted results without executing it. Running all cells never silently repeats writes or outside actions. Require a separate explicit invocation for those.
- An output can be [explored](exploration.md) or reused elsewhere with its dependencies, without copying the entire notebook.

## Terminal analysis

Saved BI analyses and Cube queries live in [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md). Hydro executes governed actions triggered from Dipper analyses and apps with opaque provenance links.

### Bound actions

**Removed from Hydro.** `query.list`, `app.preview` and `app.request` no longer exist. A Dipper app will call `run.preview` and `run.start` once [delegated access](../../../ROADMAP.md#now) is built. These rules are kept as input to that design.

Add `actions: {refund: {function: refund_order}}` to the app. Each of up to sixteen bindings names an existing external function. There are no expressions, fixed inputs or custom code. If a caller cannot see a bound function, the app is hidden. They may still run its query separately if allowed.

1. Use `query.list` to inspect bindings. Call `app.preview` with `app`, `action` and all fields of `input`. It shows the same plan as `run.preview`. Both preview and request need `app.request` on the app, access to the app and query, and the normal permissions to start and deliver the function. To require approval use the function or connector action. A policy on `app.request` closes this route.
2. For `app.request`, add the workspace `revision` shown by the preview. A changed revision refuses a new request. A retry with the same key and input returns the original run, subject to current access. The usual confirmations, approvals and overlap checks apply. Agents need both `app.request` and `run.start` in their tools, plus the function. A built-in turn waits for the run.
3. Before every send, check the binding and permissions again. Losing access can stop a waiting request even if starting that function directly is still allowed. A lost reply still needs [reconciliation](../work/action-record.md#settling-the-unknown) if a retry is unsafe. Use `run.show` to follow the request. The audit target is the function, not the potentially private app. A deliberate `run.rerun` uses the direct function path under its own permissions.

## Open questions

- How should a reproducible run pin changing source data and model outputs?
