---
concept: approval
area: kernel
status: draft
summary: "A person's decision on one exact action that a policy guards."
---

# Approval

A person's decision on one exact action that a policy guards.

## Lifecycle

`pending` → `approved`, `rejected`, `expired` or `withdrawn`

## Rules

- A request shows the action, its full input, the target, the requester, and the reason approval is needed.
- Approval covers that exact action and input, once. Any difference needs a new request.
- [Access changes](group.md#gaining-access) require an administrator to publish. A separate approval is needed only when current policy requires one.
- [Only a person](operation.md#only-a-person) can approve, never an agent acting for one. The approver must be in a [group](group.md) named by the [policy](policy.md) that asked.
- When the action executes, [everything is checked again](../work/run.md#resuming). Approval does not preserve access that was lost while waiting.
- An approval still counts only if the approver belongs to a group the current policy asks for. Otherwise a new one is requested.
- Publishing a change that removes the approver from the group they answered for withdraws their approval of any unfinished run. If current policy stops asking the group, or blocks the operation, withdraw the group's open request or approval too. Preserve a pending deadline that has already elapsed: expiry fails the step.
- Adding back a person or rule does not restore the old answer, even if the run never resumed in between. Keep the original answer on record. Changes that keep the group required and the approver in it leave the approval in place. A request already sent can still take effect. If its outcome is uncertain, check current authority before any retry.
- It is tied to the exact outside account. If the connection now points elsewhere, the action stops.
- Unrelated changes to the workspace do not affect it.
- The waiting [run](../work/run.md) holds no compute and survives restarts.
- In the first headless workflow the default deadline is 24 hours. A confirmation or approval requested by an outside agent expires no later than its grant. Revoking the grant removes the question from the inbox immediately. The decision names a single recipient group. When several groups must approve, ask one at a time; each answer must still qualify before sending. Only a different person from the requester may approve. A person who supplied fields through an [input step](../work/input.md) cannot approve the resulting action either.
- Every request expires. Rejection or expiry fails the waiting step, with a reason the function can handle.

## Example

An agent asks to refund order 1042 for $180. Finance approves. The agent then tries $280, which needs a new approval.

## Terminal decisions

`inbox.list` shows the current person's open requests. `approval.decide` accepts a decision ID and a choice of `approve` or `reject`, never a replacement action or amount. Show the authoritative request and choice before collecting fresh proof. Save the response, audit event and wake-up together. An old link or a second response cannot authorize another send. An eligible responder can still recover the original receipt with the same request key if the requester later lost their grant to run the action.
