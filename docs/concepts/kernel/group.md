---
concept: group
area: kernel
status: draft
summary: "A named set of people and services that share access."
---

# Group

A named set of people and services that share access.

## Shape

```yaml
kind: group
name: support
title: Support
owner: person/maya_chen
members: [person/sam_ortiz, person/ana_silva]
allows:
  - may: [metric.query, dataset.query]
    on: [metric/*, dataset/orders]
  - may: [shopify.create_refund]
    on: [connection/shopify_main]
```

A group can be a department, such as `finance`, or a kind of access, such as `developers`.

## Rules

### Access

- Groups are the only way to get access. Anything no group allows is refused. The one exception is a [personal connection](../data/connection.md#personal-connections), which its owner controls.
- Access adds up. Someone in both `group/finance` and `group/developers` can do everything either allows.
- A group only gives access. Limits, exceptions and approvals belong in [policy](policy.md).
- `may` lists [operations](operation.md) and [connector](../data/connector.md) actions. `on` lists [object](object.md) addresses or patterns.
- `can_undo: true` on an entry limits it to actions that can be [undone](operation.md#undo). For example, `may: [klaviyo.*]` with `can_undo: true` allows tagging but not sending.
- Allowing a query on a dataset allows all of it, except what policy hides. A [raw query](../data/raw-query.md) is a separate permission that ignores those policies.
- Anyone's access can be explained: which groups gave it, and which policies limit it.

### Members

- Members are [people](person.md) and [services](service.md). [Agents](../agent/agent.md) and other groups cannot be members.
- A group cannot act. Its members act as themselves, and [audit events](audit-event.md) name them.
- Groups can own objects, approve requests and be named in policies and [context](context.md).
- Show the changed rules, memberships and targets before publishing. Record who proposed and published the [change](change.md).

### Gaining access

Only a signed-in person who is already an active member of `group/admins` may publish access rules. Check the current workspace immediately before activation, never the proposed one.

- Require this check for changes to groups, membership rules, identity mappings, policies, exemptions and authority to act as a service. Include deletions and mixed drafts. A generic publishing permission is not enough.
- Agents and non-admins may propose edits within their permissions. Neither can activate them, even when an agent acts for an administrator.
- No automatic second signature or calculation of who benefits is required. Enforce existing approval policies, record the change and preserve the [last administrator](person.md#the-last-administrator).
- An administrator may configure trusted identity mappings in advance. Applying a mapping cannot create an administrator or change the mapping itself.

### Built-in groups

- `group/everyone` contains every active person. Its members cannot be edited, and it allows nothing until someone adds to it.
- `group/admins` allows every operation except using other people's [personal connections](../data/connection.md#personal-connections), [individual test order reads](../data/pipeline.md#inspect-a-loaded-day) and [external warehouse reads that require explicit grants](../data/connection.md#external-order-comparison). It has at least one active person. The [last administrator](person.md#the-last-administrator) has special rules. Policies and the audit trail still apply to it.

## First publishing grants

Grant `change.propose` on `workspace/current` to allow preparing a change, or `change.publish` there to also publish ordinary definitions. Neither grants authority to publish a group, policy, connection, pipeline, dataset or mixed draft. A proposal alone does not grant the right to inspect the original rules. To read a diff, the person must still qualify to publish it, be an eligible reviewer, or have proposed it and hold `change.read` on `workspace/current`. The publishing prompt respects any `change.show` restriction. Check administrator membership on the old version, both when the person authorizes publication and when the prepared version takes effect.

## Open questions

- Can a company's sign-in system manage membership, and which side wins if they disagree?
