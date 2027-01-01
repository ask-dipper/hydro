---
concept: context
area: kernel
status: draft
summary: "Written business knowledge that attaches to objects and reaches people and agents when it is relevant."
---

# Context

Written business knowledge that attaches to objects and reaches people and agents when it is relevant.

## Shape

```markdown
---
kind: context
name: march_shipping_outage
title: March shipping outage
summary: Orders were undercounted March 3-5.
type: event
attach:
  to: [dataset/orders, metric/orders.net_revenue]
  operations: [metric.query, dataset.query]
  dates: { from: 2026-03-03, until: 2026-03-05 }
deliver: full
visible_to: [group/operations, group/finance]
owner: group/operations
review_by: 2027-03-01
---

The warehouse system was offline, so 412 orders were entered on March 6.
```

Until Markdown definitions are supported, write the same fields in YAML and put the body in a `text` field.

Unlike an inferred [observation](observation.md), context is deliberately authored. An agent may propose a change from evidence but cannot publish it.

## Types

| Type | Says | Example |
|---|---|---|
| `fact` | How the business is | Wholesale is priced 40% below retail |
| `guidance` | How to approach something | Leave out wholesale when comparing promotions |
| `event` | What happened, and when | The outage above |

## Attachment

Every field in `attach` narrows when context is relevant. All fields given must match.

| Field | Matches |
|---|---|
| `to` | [Objects](object.md) the operation names or reads directly: an address, a pattern such as `dataset/shopify_*`, or a whole kind such as `metric/*` |
| `operations` | The [operations](operation.md) being called |
| `who` | The [person](person.md), [group](group.md), [service](service.md) or [agent](../agent/agent.md) acting, or being acted for |
| `dates` | A requested time range that overlaps. A request with no time range also matches |

A pattern has a single `*`, at the end. Operation names are exact. `dates` and services in `who` are not supported yet. A definition that uses them is refused, because ignoring a field would deliver the context too widely.

Context with no `attach` is found only by search.

A personal preference is context with `who: [person/maya_chen]`. `who` only decides relevance. Add `visible_to: [person/maya_chen]` to keep it private.

## Delivery

| `deliver` | What arrives |
|---|---|
| `summary` | Title, summary and address. This is the default |
| `full` | The whole text |
| `search_only` | Nothing automatic. Links and search still find it |

- Operations return matching context in a `context` field. The CLI prints it, apps show it beside the data, and agents read it. Everyone with the same access gets the same context.
- Show relevant permitted context automatically during action discovery, [previews](operation.md#simulation) and [confirmation](confirmation.md). Neither a preview nor an acknowledgement is required just because context matches.
- Automatic context has a size limit. The most specific attachment comes first: an exact address, then a pattern, then a whole kind. When the limit is reached, the rest shrinks to summaries, then to a count. The limit is 8 KB for each result.
- Search looks for every word in the address, title, summary and text of any context the caller may read, whatever it attaches to. Results follow the same size limit, and include the whole text only for `deliver: full`.
- Ordinary results may omit repeated context to save space.
- An `ai` [step](../work/function.md) receives only the context its function passes to it, so runs stay predictable.

### Access

- Automatic delivery, search and links all require access to the context and every object it names exactly. Automatic delivery also requires access to the matched object. Omit inaccessible items before counting or summarizing.
- An object matched only by a pattern or kind is not named exactly. Search can therefore return that context to people who cannot read the objects it covers. Set `visible_to` when the text is sensitive.
- Reading context needs no separate grant. `visible_to` lists people and groups and can only narrow access, for administrators too. [Policy](policy.md) on `context.read` can narrow it further. Withhold context whenever such a policy applies, including one that asks for approval.
- An agent sees at most what the person it acts for may see. Its allowed functions narrow exact attachments, including when it searches or follows a link.

### Terminal workflow

- Discover callable functions with `function.list`. Use `function.show {name}` for the action, input constraints, account and guidance. Description, preview and a confirmation show guidance for `run.start` on that function and connection. Check it again at the prompt and when answering. A changed summary invalidates the earlier proof.
- Use `context.search {query}` and `context.show {name}` for direct lookup. Only function and connection attachments can currently resolve by exact address. An unavailable link and an inaccessible link return the same refusal.
- Published context is a protected definition. A proposal, review or publication must allow the reader to see both sides under current access. An otherwise eligible reviewer cannot see an unreadable note, even in the publication inbox. Until private authoring is available, an administrator must publish every note.

## Rules

- Context points at objects. Objects do not list their context, so annotating one never edits it.
- Context informs and never enforces. Use [policy](policy.md) for mandatory restrictions, [eligibility](../work/function.md#eligibility) for business preconditions and [metrics](../bi/metric.md).
- It cannot grant permission or stand in for an [approval](approval.md).
- It is a [definition](definition.md), so every edit is a [change](change.md). Agents may propose context and never publish it. A person can save context that applies only to themselves at once, without review.
- Attaching to a pattern, a whole kind, or a group or an agent needs broader permission than attaching to one object, because it can steer everyone.
- The version delivered is recorded with the conversation or [audit event](audit-event.md), so a decision can be explained later.
- Context past `review_by` is still delivered, marked as possibly outdated.
- Context cannot attach to other context, and does not spread through lineage.
