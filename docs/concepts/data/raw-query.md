---
concept: raw-query
area: data
status: draft
summary: "SQL sent straight to the warehouse, with full read access and no governed meaning."
---

# Raw query

SQL sent straight to the warehouse, with full read access and no governed meaning.

It is for people such as developers who need to see everything exactly as it is stored.

## Shape

```yaml
kind: group
name: developers
members: [person/sam_ortiz]
allows:
  - may: [warehouse.query]
```

The entry has no `on`, because it covers the whole warehouse.

## Compared with other queries

| | [Metrics](../bi/metric.md) | `dataset.query` | `warehouse.query` |
|---|---|---|---|
| Reads | Cubes | Datasets the caller may see | Every table in the warehouse |
| SQL | None | Standard queries | Anything the warehouse can read with |
| `hide` policies | Apply | Apply | Do not apply |
| Result is governed | Yes | No | No |
| [Audit event](../kernel/audit-event.md) | Yes | Yes | Yes |

## Rules

- It has the effect `read`. The warehouse sign-in it uses cannot write, whatever the SQL says.
- It ignores [hide policies](../kernel/policy.md), metric rules and join checks. That is its purpose.
- Only a [group](../kernel/group.md) that names `warehouse.query` gives it. Permission to query datasets, or a pattern such as `*.query`, does not.
- Granting it requires an [administrator](../kernel/group.md#gaining-access). Show that the grant exposes all warehouse data before publication.
- A policy can still block it or require [approval](../kernel/approval.md), such as when the caller is an agent.
- Human access never delegates raw access by itself. Both built-in and outside [agents](../agent/agent.md) need `warehouse.query` explicitly in their permitted operations and in the authority delegated to them by a person who currently has it. Wildcards and ordinary data access do not count. Show the model exposure risk when granting it. Do not ask again for each query unless policy requires it.
- Apply the same check before passing raw SQL or results to an agent through a saved query, view, tool response or conversation. Opening a result does not grant the agent access. Recheck on each use, including after revocation.
- Use the existing operation through the CLI, API or agent tools. Do not add a database protocol gateway for external clients. Nobody gets their own warehouse sign-in through this operation, so removing access takes effect at once.
- The audit event keeps the full SQL. Only people with raw access can read that text, because it may contain hidden values.
- Results are labeled as ungoverned. They do not name the [publications](publication.md) they read.
- Time and cost limits apply.

## Acceptance scenario

Give an analyst raw access but not their agent. A governed metric hides a restricted row. The analyst can read it through a labeled raw result, but neither an agent call nor opening that result in the shared view sends it to the model. Explicitly delegate raw access and run a read. Revoke the grant: the next agent call and reuse of the cached result are denied while the analyst retains access. Verify the warehouse refuses a write, the table is unchanged, time and spending limits apply, and the audit records the attempts.

## Not this

It cannot save anything. To keep a result, build it with a [pipeline](pipeline.md). To keep a list by hand, use an [editable dataset](editable-dataset.md).

## Open questions

None for now.
