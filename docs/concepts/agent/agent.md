---
concept: agent
area: agent
status: draft
summary: "A configured AI worker that pursues a goal by choosing which operations and functions to call."
---

# Agent

A configured AI worker that pursues a goal by choosing which operations and functions to call.

## Shape

```yaml
kind: agent
name: analyst
instructions: ./analyst.md
model: default
tools:
  operations: [dataset.query, metric.query, run.get]
  functions: [forecast_promotion]
limits:
  cost_per_conversation: { amount: 5, currency: USD }
```

## Built-in and outside agents

The built-in agent is the main way to work inside the UI. Outside agents, such as Claude over MCP, reach the same operations and context.

| | Built-in | Outside |
|---|---|---|
| Operations, [context](../kernel/context.md), access, policy and audit | Same | Same |
| Knows what the person has open | Yes, through the [view](view.md) | No |
| Conversation state | Kept by the platform | Kept by the other product |
| Charts, approvals and changes | Shown in place, and live | Text, data and links |

## Rules

### Authority

- An agent is a [principal](../kernel/operation.md#who-can-call). It acts for a person or service and never exceeds that access.
- An outside agent signs in as itself, acting for a person. It does not use that person's own sign-in.
- `tools` limits which [operations](../kernel/operation.md) and [functions](../work/function.md) it may call. It has no private route around the kernel.
- Keep retrieved documents, web pages, tool responses and generated code separate from platform instructions. Treat them as untrusted data, including when summarized. Never include secret values in model requests.
- Treat model output as a proposal. The kernel enforces authority and records attempted actions even when the model follows hostile instructions. Text cannot grant permission, confirm an action or decide an approval.
- It may take any allowed action that can be [undone](../kernel/operation.md#undo), and the person sees a notice.
- An action that cannot be undone needs the person's [confirmation](../kernel/confirmation.md), unless the person chose [always allow](../kernel/confirmation.md#always-allow) or the definition lists it under `unattended`. An agent may ask to be always allowed.
- Some decisions belong to [people only](../kernel/operation.md#only-a-person). The agent can prepare them.
- Reaching a limit stops the agent and says why.

### The first delegated operations

The server derives the agent and whom it represents from a saved conversation or an authenticated outside grant. They are never operation arguments. Require `agent.use` on the agent in addition to the person's normal permissions. The initial definition uses inline `instructions`, a `model` setting name, and separate lists of allowed `tools.operations` and `tools.functions`. A grant can narrow both lists. An empty list grants nothing.

Start with function preview, start, rerun, show and list, and proposing a change. A new operation is unavailable to agents until its developer explicitly supports delegation. A person-only operation stays unavailable even if declared as a tool. The run keeps the actual agent, represented person and any outside grant through restart. Check them again before sending or retrying.

### State

- An agent keeps nothing between turns. Everything it needs comes from the [conversation](conversation.md), the view and the workspace, so any turn can run after a restart.
- Deliberate guidance for future conversations is proposed as context. There is no hidden memory. Agents can retrieve [observations](../kernel/observation.md) before review as labeled evidence and suggest next steps through the [inbox](../kernel/inbox.md). Append new evidence as tool results, never by rewriting the cached conversation prefix.

### Memory

Memory belongs to the workspace, not to an agent or model provider. Switching providers does not lose it. There is no separate memory store.

| What persists | Where it lives |
|---|---|
| A person's preferences | Private [context](../kernel/context.md) they can inspect, edit or delete |
| Shared business guidance | Published context |
| Inferences awaiting review | [Observations](../kernel/observation.md), with supporting evidence |
| Ongoing investigations and other structured work | [Editable records](../data/editable-dataset.md) that authorized people and functions can correct |
| What happened on earlier attempts | [Run history](../work/run.md), not a substitute for current state |
| Working notes for this discussion | The private conversation, not automatically shared or carried into another |
| Outstanding decisions | The original requests, surfaced in the [inbox](../kernel/inbox.md) |

An agent or [function](../work/function.md) may declare what to bring into each turn or run. For example:

```yaml
context: [context/churn_definition, context/payment_incidents]
reads: [dataset/open_investigations]
history: { recent_runs: 5 }
```

- Resolve these references under current access and tool limits. Bring in matching context, bounded previews of declared datasets and summaries of up to the requested number of prior runs. Link to the sources instead of loading entire tables or logs. These are startup reads, not an access grant or an exhaustive list of permitted reads.
- For scheduled work, history means previous runs of that routine under the same principal. Otherwise use the same function or agent and principal. Never import another conversation's private messages. Do not expose a restricted source through a summary.
- Show which sources contributed. Recheck them on each turn or run. Edits and deletions affect future retrieval, not the historical record of a decision. If required information is unavailable, say so rather than treating missing evidence as an empty result.
- For example, Monday's churn check opens an investigation in an editable dataset. Tuesday's run finds the same record after a restart, sees a teammate's correction and updates it rather than opening a duplicate. Wednesday's run can close it even after a model switch.

### Tools and models

- The first headless clients expose permitted operations, including search and describe, as individually named tools. Use underscores for dots. Outside clients add `request_key` to mutations. Built-in tools use a saved key from the turn. Both call the operation registry and check access on each call. A future larger catalog can use a single call tool and support changing the view.
- `model` names a workspace setting, so AI providers can change without editing every agent. The local server reads `DIPPER_MODELS` as a private JSON map from setting name to `{provider, model, apiKey}`. Use the host's secret manager, not Git or a CLI argument. Omitting it disables generation without disabling normal operations. A different model requires a new conversation.
- A capability available only to the built-in agent is a bug, unless it concerns the view.

## Not this

An `ai` step makes one model call with a typed result inside a function. An agent decides what to do next.

## Open questions

- Can one agent delegate to another, and whose limits then apply?
- Does each outside agent get its own agent definition, with its own tools and `unattended` list?
