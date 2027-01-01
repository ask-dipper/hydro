---
concept: confirmation
area: kernel
status: draft
summary: "A person's go-ahead for an action that an agent or app prepared for them, given once or always."
---

# Confirmation

A person's go-ahead for an action that an agent or app prepared for them, given once or always.

A support ticket can contain text telling an agent to issue a refund. The person it acts for may be allowed to do that, so access and [policy](policy.md) alone would let it through. Confirmation makes sure the person meant it.

## When it is needed

An [agent](../agent/agent.md) or an [app's](../app/app.md) custom code needs one for any action that [cannot be undone](operation.md#undo). Actions that can be undone go ahead with a notice. The [full table](operation.md#what-happens-by-default) covers every kind of caller.

A [policy](policy.md) can require confirmation for more.

## Rules

- The platform shows the confirmation itself. App code and agents cannot draw, answer or skip it, even from a CLI that is already signed in. See [only a person](operation.md#only-a-person).
- It shows the action, its exact input, the target account and any matching [context](context.md).
- It covers that action once, unless the person chooses always allow. Any difference needs a new one.
- Inside a [function](../work/function.md), the question comes when the run reaches the action, because only then are the amount and target known. The run waits.
- Start with one decision per action. The [inbox](inbox.md) can list several requests together without a separate bulk confirmation flow.
- A "yes" in a [conversation](../agent/conversation.md) does not count, because the message may have been written or prompted by someone else. The terminal inbox shows which agent requested the action. A separate approval, if required, follows the person's confirmation.
- An outside agent receives a link to give to the person. The action waits until they decide.
- Unanswered confirmations expire.

## Always allow

A person can let an agent take an action from now on without asking. The agent may request this, and the choice also appears on every confirmation.

```yaml
address: confirmation/5tq8
always: true
person: person/maya_chen
agent: agent/analyst
action: shopify.create_refund
on: connection/shopify_main
when: { input.amount: { lte: 50 } }
```

- Only the person can grant it, on a screen the platform shows. An agent's request cannot grant itself.
- It covers one agent, one action and one connection, for that person only. `when` is an optional limit on the input.
- It lasts until the person or an administrator removes it. Removing it takes effect at the next action.
- It skips the question and nothing else. Access, [policy](policy.md) and [approval](approval.md) still apply every time.
- It ends if the connection is pointed at another account. Inside a function, it covers only actions that match it exactly.
- If someone else publishes a new version of the agent, its next use asks once more. The person agreed to the agent as it was.
- A policy can block it for chosen actions, so they always ask. That also stops permissions already granted.
- It never covers erasing data or a decision that [only a person](operation.md#only-a-person) can make.
- Show the exact scope before granting access. Explain that misleading content can cause an agent to act within that scope without asking again. People can inspect and revoke grants in one place. Each use is recorded with the permission that covered it.
- An outside agent can have it too, tied to that agent's own sign-in.

### Terminal grants

To approve once, use `confirmation.decide` with the request ID and `choice: approve`. Add `always: {}` for future matching requests, or `always: {when: {field: amount_cents, lte: 5000}}` to cap one integer field. The current request must fit the scope. The trusted prompt shows the scope and risk before taking fresh proof. Each grant replaces the previous one for that person, agent, outside sign-in, connection and action.

A grant covers only new requests, never an earlier pending decision. Recheck the same grant before sending and each retry. An overlapping action always needs a fresh answer. Changing the agent or its connection retires the grant, even if reverted. A policy on `confirmation.always` at the agent, function or connection stops both granting and relying on permission. The action itself still needs its own access and approvals. A temporary block or loss of a group permission suspends use, not the underlying grant. Suspending the person retires the grant.

Use `confirmation.grants` to see active allowances and `confirmation.revoke` with the allowance ID to withdraw one. An administrator can inspect another person's grants by passing their person name. The audit trail links each use to the grant and its original human decision.

## Working unattended

Always allow is one person's choice. To let an agent act without asking for everyone it works for, list the actions in its definition:

```yaml
unattended: [slack.post_message]
```

Only a person can publish that list, and they need permission to perform those actions. Policies still apply. An agent acting for a [service](service.md) has nobody to ask, so an action that cannot be undone is refused unless it is on the list.

## Not this

An [approval](approval.md) comes from someone with authority, because a policy asked for it. A confirmation comes from the person the action is for. One action may need both.
