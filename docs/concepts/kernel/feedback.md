---
concept: feedback
area: kernel
status: draft
summary: "A person's reaction, correction or suggestion about a specific answer, result or workspace object."
---

# Feedback

A person's reaction, correction or suggestion about a specific answer, result or workspace object.

## Shape

```yaml
address: feedback/183
author: person/isaac
target: metric/orders.net_revenue
type: correction
message: Cancelled orders should be excluded.
status: open
```

## Rules

### Giving feedback

- A reaction needs no explanation. People can also describe a preference, correct a result, report a problem or propose a business rule. Record the author, time, target and version or result they saw. For a chart or answer, identify the specific component or message within its app or conversation.
- The same operations accept feedback from an app, a conversation or the CLI. Targets include metrics, datasets, apps, function results, automated decisions and [observations](observation.md).
- An edit, a regenerated answer or a rejected change is weak evidence, not a statement by the person that something was wrong. Never attribute an inferred correction to them.

### Acting on it

- Investigate the immediate problem first. Distinguish a mistaken answer from a faulty definition or stale source data. Show the corrected result if it can be verified and explain any difference from the published calculation. Otherwise say what remains uncertain.
- **Just this time** applies the correction to the current task only. Do not reuse it for learning. **Remember for me** saves private [context](context.md). **Propose a change** prepares a draft [change](change.md) showing the affected objects. None silently changes shared behavior.
- Otherwise feedback may support observations within its existing scope. Feedback on a private conversation stays private. To involve an owner, show the author exactly what will be shared and send only the authorized issue description. Never share the conversation by association. Recheck access to linked evidence separately.
- Most feedback stays `recorded`. Only a concrete issue needing follow-up becomes `open` and reaches the responsible owner's [inbox](inbox.md). Group duplicate reports without exposing other authors or private evidence.
- The responsible owner can mark an issue `resolved` or `dismissed` with a reason. Record who decided, when, and links to any resulting change or [evaluation](../work/test.md#evaluating-an-agent). Creating a draft alone does not mean the problem is fixed. Show the outcome to the author within their current access.

## Acceptance scenario

Someone flags cancelled orders in a private revenue answer. The agent verifies the discrepancy and offers a corrected calculation. Choosing **Just this time** creates no shared suggestion. Repeat with **Propose a change**. The metric owner can review the proposed exclusion without reading the conversation. The published number stays unchanged until publication, and the resolution links back to the change.

## Open questions

- When should a new report reopen a resolved issue rather than start another one?
