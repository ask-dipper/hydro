---
concept: observation
area: kernel
status: draft
summary: "An inference from permitted workspace activity, with evidence, not an established business rule."
---

# Observation

An inference from permitted workspace activity, with evidence, not an established business rule.

Learning is the process of finding, comparing and using observations. A useful observation can reach an agent immediately. Publishing a definition is a separate decision.

## Shape

```yaml
address: observation/82
subject: metric/orders.net_revenue
scope: group/finance
statement: Finance reports usually exclude test orders.
status: inferred
as_of: 2026-12-30
evidence:
  supporting_reports: 8
  conflicting_reports: 2
  independent_authors: 3
  examples: [app/weekly_sales, app/monthly_sales]
```

## Rules

### Learning from work

- Learn asynchronously from permitted queries, published apps and models, functions, run history, changes, corrections and feedback. Never delay the original work. A workspace without AI can still detect recurring filters, calculations and sequences.
- Keep links to the evidence, its version, time, authorship and scope. Distinguish independent contributions, generated work and human review. Refreshes, retries, copies and answers influenced by this observation are not independent support for it.
- Group related claims by subject and scope. Keep supporting, contradictory and narrower examples separate. “Three calendar months” is not necessarily “90 days”. Show freshness, source quality, independent use and disagreement rather than one unexplained confidence score.

### Using observations

- People and authorized built-in and outside [agents](../agent/agent.md) can retrieve unconfirmed observations with their sources. Label them as inferred, never as instructions. Observations can help interpret intent or suggest alternatives. State material assumptions and cite the evidence.
- A published metric defines its calculation. Explicit [context](context.md) outranks inference within its scope. If finance and marketing use different meanings, keep both scopes. If equally authoritative sources disagree in the same scope, show the disagreement and ask when it matters. Never silently pick the most popular answer.
- No amount of evidence changes a definition, grants access, waives approval or authorizes execution. A hundred approved refunds do not authorize the next one.
- An observation is not hidden agent memory. People can inspect, dispute or dismiss it and correct its sources. Record what evidence informed an answer so it can be explained without changing past messages.

### Access and forgetting

- Private [conversations](../agent/conversation.md) and corrections contribute only to that person's private observations. They never contribute to team counts or suggestions. Sharing an insight requires a deliberate, authorized change without private source material.
- Restrict learning to the workspace and permitted purpose. Check current access to the subject and evidence before retrieval or delivery, including to outside agents. Use only evidence the recipient may read. Recompute the claim, counts, ranking and citations from that subset or withhold the observation entirely. Hiding citations alone is insufficient.
- When access is lost, immediately stop serving affected results, including cached ones. Remove deleted evidence from derived knowledge. Reassess observations when source definitions change, age out stale evidence and withdraw unsupported claims and suggestions.

### From evidence to action

- Most observations stay available for lookup. Send a suggestion to the [inbox](inbox.md) only when there is a concrete, useful next step. Explain the discrepancy, show the evidence and offer a preview. Do not interrupt the original work.
- Repeated calculations might suggest a metric, repeated reports a routine, repeated steps a function, and repeated misunderstandings a context correction or test. Prefer fixing the underlying definition over adding instructions to work around it.
- A person can turn a suggestion into a [change](change.md). Acceptance of an idea does not publish it. Once a correction is published, re-evaluate the evidence instead of continuing to suggest the old behavior.

## Acceptance scenario

Before review, an agent can report the published revenue figure and explain that eight of ten visible finance reports exclude test orders. It cannot substitute the filtered figure under the same metric name. A person who cannot see those reports learns nothing about them, even through counts. After a correction is published, the original suggestion disappears.

## Open questions

- Which evidence should expire automatically, and how should a workspace set retention by source?
