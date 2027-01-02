---
concept: policy
area: kernel
status: draft
summary: "A guard that hides data, blocks something or requires a decision, whatever access people have."
---

# Policy

A guard that hides data, blocks something or requires a decision, whatever access people have.

[Groups](group.md) give access. Policies limit it and never grant any.

## Shape

Require approval:

```yaml
kind: policy
name: large_refunds
applies_to: [shopify.create_refund]
on: [connection/shopify_main]
when: { input.amount: { gt: 100 } }
require_approval: [group/finance]
```

Require approval from finance for anything an agent does in Shopify that cannot be undone:

```yaml
kind: policy
name: agent_shopify_actions
applies_to: [shopify.*]
when: { can_undo: false, caller: agent }
require_approval: [group/finance]
```

Hide a column:

```yaml
kind: policy
name: customer_emails
hide: [dataset/orders.customer_email]
except: [group/developers]
```

Hide rows from some people:

```yaml
kind: policy
name: wholesale_orders
who: [group/retail]
hide: [dataset/orders]
rows: { channel: wholesale }
except: [group/finance]
```

## Fields

| Field | Meaning |
|---|---|
| `require_approval`, `require_confirmation: true`, `block: true` or `hide` | What the policy does. Exactly one |
| `applies_to`, `on` | The [operations](operation.md) or [connector](../data/connector.md) actions it guards, and on which [objects](object.md) |
| `when` | Conditions on the input, the [effect](operation.md#effects), whether it `can_undo`, and the kind of `caller` |
| `who` | Whom it limits. Everyone, if left out |
| `except` | Whom it does not limit. This wins over `who` |

## Rules

- A policy covers everyone unless it says otherwise. Prefer `except` to `who`, so new groups start out limited.
- If several policies match, all of them apply. A block wins over an approval, and every approval asked for is needed.
- The [default for each caller](operation.md#what-happens-by-default) applies first. Policies only make it stricter.
- `except` lifts only its own policy.
- To make an agent ask every time, block `confirmation.always` on that action or connection.
- `hide` applies to every route to the data, including metrics, dataset queries, sandboxes and agents, with two exceptions.
- The first is a [raw query](../data/raw-query.md), which reads everything and needs its own permission.
- The second is a [pipeline](../data/pipeline.md) build. Builds read their declared inputs in full, so publishing a pipeline that reads hidden data requires access to that data unhidden.
- An agent is limited by the policies on whoever it acts for, as well as any that name the agent.
- The kernel enforces policies. Prompts are never a security control.
- Any decision can be explained: which policies matched, and why.
- Only a [workspace administrator](group.md#gaining-access) can publish policy changes. Evaluate publication under the existing policies, including any required independent approval.
- Guard policies accept `who`, `except` and `when` (`can_undo`, `caller`, and exact or bounded numeric `input` conditions), with `rule` set to `block: true`, `require_confirmation: true`, or `require_approval` naming one group or a list of groups.

## Terminal restrictions

For the order comparison, hide columns by address, for example `hide: [dataset/orders.subtotal]`. To hide a channel, use `hide: [dataset/orders]` and `rows: {channel: pos}`. Both forms accept lists of groups for `who` and `except`. Resolve these restrictions together, including for administrators. Never let a second group silently restore access. A missing column, group or dataset blocks publication. A service is subject to all default restrictions. It cannot join the administrators.

A hidden column blocks members that use it, even if only in a filter or calculation. A hidden channel removes rows before aggregation. Refuse to filter explicitly for a hidden channel. Mark a partial result without listing hidden values. Do not return unfiltered build counts under either restriction.

## Copies

A `hide` policy covers the columns and rows it names. It does not follow their values into a dataset built from them.

- Publishing a [pipeline](../data/pipeline.md) that reads hidden columns lists them, and points out output columns that look like copies. It offers to hide those too, in the same [change](change.md).
- This is a notice. It never blocks publishing, and dismissing it is recorded.
- The author can already see the hidden data, so they are the right person to decide.
- A new dataset is visible only to [groups](group.md) that allow it, so check broad patterns such as `dataset/*`.

This is a deliberate choice. Restricting everything built from sensitive data would hide many harmless columns and make the platform less useful. It can become stricter once the platform can trace columns reliably.

## Open questions

- Do limits over time, such as "$1,000 of refunds a day", belong here in the first version?
