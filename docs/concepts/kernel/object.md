---
concept: object
area: kernel
status: draft
summary: "Anything in a workspace that has its own address."
---

# Object

Anything in a workspace that has its own address.

Metrics, functions, runs, people, policies and context are all objects.

## Address

An address is `kind/name`, such as `app/weekly_sales`, `person/maya_chen` or `run/8f2k`. Links, search, [policy](policy.md), [context](context.md) and the CLI all use it.

An object that belongs to another includes its parent's name, such as `metric/orders.net_revenue`, `dimension/orders.channel` or `record/promotion_plans.8f2k`.

## Families

| Family | Examples | Lives in | Changes through |
|---|---|---|---|
| Defined | Budgets, saved queries and components, tests, functions, connectors, cubes, metrics, apps, policies, groups, services, context | Git, as [definitions](definition.md) | A published [change](change.md) |
| Recorded | Events, feedback, observations, people, personal connections, records, runs, action records, publications, approvals, confirmations, conversations, audit events | Operational store. Publications also live in the warehouse | [Operations](operation.md) only |
| Built in | Operations | The platform itself | A platform upgrade |

## Shared by every object

- An address, a title, and links to and from other objects
- An owner, which is a [person](person.md) or [group](group.md). Recorded objects belong to the [principal](operation.md#who-can-call) that created them, and built-in objects to the platform.
- Three operations: `object.get`, `object.search` and `object.links`
- Access given by [groups](group.md) and limited by policy

## Rules

- An address is never reused, even after its object is deleted. History keeps pointing at the right thing.
- Links are derived from references. Nobody maintains them by hand.
- Get, search and links leave out objects the caller may not see, without revealing that they exist.
- The CLI can print any object as YAML, including recorded ones.
- Lifecycles belong to each kind. There is no general `object.update` or `object.delete`: publishing a metric and canceling a run are different operations.

## Discovery

- The workspace search box, CLI, API and agent tools use `object.search`. Search across kinds by default. A result identifies the object, explains the match and offers relevant next steps. Finding a function never runs it.
- Opening an object shows related work through `object.links`. For example, an orders dataset leads to its metrics, joins, producers, apps, [matching functions](../work/function.md#discovering-functions), context and recent changes. Derive these from references and history, not a second catalog.
- Apply access and policy **before** ranking. Hidden objects, fields, context and activity must not affect suggestions, snippets, relationship counts or ordering. Recheck access when opening a result or starting work.
- Rank by fit to the request, including names, descriptions and synonyms. Use endorsement, freshness, permitted usage, the person's own history and links to the current [view](../agent/view.md) to distinguish relevant matches. Popularity is not authority.
- Agents look for existing answers and reusable work before writing new queries or building new objects. Prefer an applicable endorsed app, governed metric, function or saved analysis. A poor match is not a reason to reuse one.

### Endorsement

An endorsement says a group stands behind a particular version of a definition. It helps someone distinguish the finance team's official dashboard from a popular experiment.

- Only someone authorized to endorse for that group can give, renew or withdraw its endorsement. Record the group, person, time and reviewed version. Naming a group in a file cannot endorse on its behalf.
- Show current endorsements beside results. They never grant access, certify underlying data as fresh or replace approval. A material change to the definition or a dependency affecting its meaning suspends the endorsement until reviewed. If the impact is unclear, require review.
- For example, changing how a dashboard calculates retention removes its endorsement from ranking until the group renews it. A person without access to the dashboard sees neither the result nor a count hinting that it exists.

## Open questions

- Which parts deserve their own address? Steps, partitions and inline components have none for now.
