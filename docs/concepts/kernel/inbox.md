---
concept: inbox
area: kernel
status: draft
summary: "A person's list of decisions, requests and suggestions they can act on across the workspace."
---

# Inbox

A person's list of decisions, requests and suggestions they can act on across the workspace.

A person can close an app, leave a conversation or go offline. The work still finds them. A request raised by a routine works exactly like one raised during a conversation. No agent needs to be running.

## Shape

Example of a suggestion as seen by its recipient:

```yaml
source: observation/82
for: group/finance
section: suggested
title: Should net revenue exclude test orders?
why: 8 of 10 finance reports exclude them. The published metric includes them.
next: Preview the difference and propose a metric change.
options: [inspect_evidence, preview, draft_change, snooze, dismiss]
```

## Rules

### What belongs here

| Section | Example | What resolves it |
|---|---|---|
| Needs review | The shop may have paid a refund | An authorized person [settles the outcome](../work/action-record.md#settling-the-unknown) with evidence |
| Waiting for you | A research run requests another $5 | The scoped [spending request](budget.md#additional-spending) ends |
| Waiting for you | Finance must approve $180 | The [approval](approval.md) ends |
| Waiting for you | An agent prepared a payment | The intended person answers the [confirmation](confirmation.md), or it expires or is withdrawn |
| Waiting for you | A run needs a corrected shipping address | A valid [answer](../work/input.md) is recorded, or the request ends |
| Needs review | A viewer reports stale figures on a chart | The owner resolves or dismisses the [feedback](feedback.md) with a reason |
| Suggested | An agent noticed a recurring reporting discrepancy | Someone takes up the suggestion, dismisses it, or its evidence goes stale |

- Show what happened, why it matters, who is asking, what is blocked, the deadline if any, and the next available actions. Link back to the source. A recipient need not read an entire conversation to decide.
- Put uncertain outcomes and blocked work ahead of suggestions. Ordinary progress, successful runs and raw [observations](observation.md) stay in history unless a person has something to do.
- A person or agent with permission to propose work can suggest a concrete next step to the person they work for or the responsible owner. Show the proposer. An agent cannot label a suggestion as a mandatory decision. Only the underlying workflow can require an answer.

### One request, many places to answer

- The inbox is a view, not another task database. The source owns the request, recipients, deadline, available responses and outcome. The same request can appear in an app, conversation, CLI and inbox. Persist the request with its cause so a crash cannot lose it. Retrying delivery never creates a second decision.
- The terminal list returns up to 100 eligible items. Show unresolved outside actions to those with settlement permission first, then pending run decisions, [input requests](../work/input.md#terminal-input) and finally publication reviews. Use `section` (`settlements`, `decisions`, `inputs` or `publications`) and a zero-based `offset` to page independently. Each item includes an opaque ID. Review the full action or draft before answering through its own operation.
- List, inspect and respond through the same operations everywhere. A response invokes the source's operation, never a generic “accept”. Require [human presence](operation.md#only-a-person) where that operation requires it. An agent may explain or prepare a draft, not impersonate the recipient. A chat message is not a decision.
- Recheck access and source state when listing, opening and responding. Never expose a restricted title, count, reason, input, conversation or evidence through a notification. Routing does not grant access. External notifications link back to the live request.
- For a group request needing one answer, all eligible members see the same request. Record the first valid response atomically with the responder and outcome. Other members see it was handled; a stale response cannot execute anything. Requests needing several decisions remain open until the source's requirements are met.
- If nobody can answer a required request, surface the routing problem to the responsible owner without exposing protected details. Never treat silence as consent. Expiry, cancellation and access changes follow the source rules. Canceling a run does not hide an unknown action.

### Keeping it useful

- Read and snooze state belong to each person. Snoozing changes reminders, not deadlines or run state. Required work cannot be dismissed. It remains discoverable while snoozed and resurfaces no later than its deadline. An unresolved outside action remains visible.
- Combine repeated suggestions about the same subject and proposed change. Show supporting and conflicting evidence. Dismissal hides a suggestion for that person until materially new evidence arrives. It does not erase evidence or decide for anyone else.
- Taking up a suggestion to change a definition creates or opens one draft [change](change.md). Link it back and close the suggestion for the group. The draft still needs normal review and publishing. Suggestions to run existing work use the normal invocation path, with all its checks.

## Acceptance scenario

An agent proposes excluding test orders while the finance team is offline. Ten more refreshes produce no extra inbox entries. Two people open the suggestion simultaneously and both choose to draft the change. They get the same draft; the metric has not changed. In the meantime an approval from a different run expires. Answering its old link cannot resume that run.

## Open questions

- Which reminders belong in a digest, and when should overdue work escalate to another eligible person?
