---
concept: action-record
area: work
status: draft
summary: "The lasting record of one attempt to change something outside the workspace."
---

# Action record

The lasting record of one attempt to change something outside the workspace.

A crash can leave us unsure whether a refund went through. The action record keeps that doubt visible until someone settles it.

## Shape

```yaml
address: action_record/3kf9
action: shopify.create_refund
connection: connection/shopify_main
account: acme.myshopify.com
input: { order_id: "1042", amount: 180 }
run: run/8f2k
acting_for: person/maya_chen
approval: approval/7hq1
outside_key: 3kf9-1042
undo: none
state: unknown
```

## States

| State | Meaning |
|---|---|
| `ready` | Prepared and not sent. It may be waiting for [approval](../kernel/approval.md) or [confirmation](../kernel/confirmation.md) |
| `sending` | Recorded as about to go out |
| `happened` | The outside system accepted it |
| `did_not_happen` | It was refused, stopped or never sent |
| `unknown` | It may have been sent, and no answer was saved |

## Rules

### Before sending

- The account and input are fixed when the record is created. If the [connection](../data/connection.md) now points to another account, the action stops.
- Access, policy, approval and the connection are [checked again](run.md#resuming) immediately before sending.
- `sending` is saved before the request leaves. If it cannot be saved, nothing is sent.

### One at a time

- Save any [exclusive resource keys](function.md#exclusive-resources) with `sending`. While the outcome is `sending` or `unknown`, block other actions declaring any of those keys, even across cancellation or restart. Recovery of the original attempt follows the normal retry rules. Release the restriction only when the outcome is known, then recheck waiting work.

- While a record is `sending` or `unknown`, another attempt with the same action, account and input is held. The check and the move to `sending` are one step, so two attempts cannot both pass.
- A definite refusal from the receiver releases the held action to its usual checks. After a manual finding of `did_not_happen`, require a person to release a held duplicate. With nobody to ask, stop at `needs_review` and list the manual findings in `settled_absent`.
- If it did happen, a rerun or retry stops and asks whether to do it again. Separate requests, such as two people posting the same message, continue unless the action declares an [overlap](#overlapping-actions).
- After an `unknown` is settled as `happened`, every held attempt asks. With nobody to ask, its run moves to `needs_review`.

### Overlapping actions

Maya refunds $50 on an order, and an hour later Leo does the same. These are two requests, so an idempotency key does not link them. Leo may not know about Maya's refund, or he may mean a second one, for a different problem. Only a person can tell.

- A [connector](../data/connector.md#overlap) names the inputs that make two actions overlap, such as the order. Other inputs, such as the amount, may differ.
- While an overlapping action is `sending` or `unknown`, the new one is held, as an identical one would be. All functions using a test action must agree on the types of the fields that determine overlap. Pin those types from first use, even when the last function is removed. An edit cannot escape a hold by turning order number 1042 into the string "1042".
- If one already `happened`, the platform asks before sending: "Maya refunded $50 on this order an hour ago. Refund another $50?"
- The question goes to the person the action is for, even if they started it themselves. Agents, custom app code and [always allow](../kernel/confirmation.md#always-allow) cannot answer it. If a [confirmation](../kernel/confirmation.md) is also needed, both are one question.
- It is asked before any [approval](../kernel/approval.md), and the approver sees the earlier actions too. Show previous requests for the same function, connection and input fields in the decision. For other functions or restricted inputs, check read access to each request. Warn about withheld actions without disclosing their inputs. Outside a decision, the normal read rules always apply.
- The answer covers the actions that were shown. If another one happens before sending, it asks again.
- With nobody to ask, such as in a routine, the run moves to `needs_review`.
- Actions that were undone do not count.
- Connectors that support pre-send `look_up` (such as `shopify.refund`) inspect the outside system before asking and again before sending. Provider-side effects not recorded in Hydro are surfaced as `external_prior` on decisions and runs, trigger owner confirmation (or `needs_review` for routines), and invalidate earlier approvals if a new outside effect appears before send.

### Reading the answer

- If the outside system clearly refuses the first attempt, or could not be reached at all, the action `did_not_happen`.
- A refusal of a repeat proves nothing about the attempt before it, so the outcome stays uncertain.
- A timeout, a dropped connection or a server error is uncertain. For the loopback receiver a refusal during connect proves non-delivery on the first attempt only. Treat malformed replies and replies over 4 KiB as uncertain.
- If saving a known answer fails, retry that local write before surrendering to crash recovery. A concurrent request waiting on this one must not prevent the answer being saved.

### After a crash

- If the action is safe to repeat, it is sent again with the same key and the same input.
- A key is trusted only for as long as the outside system remembers it, which the [connector](../data/connector.md) declares. The time counts from when `sending` was saved. After that, the outcome is `unknown`.
- If access was removed or the connection is gone, it is not sent again. That does not show the first attempt failed, so the outcome is `unknown`.
- An action that is not safe to repeat becomes `unknown` and is never sent again automatically.

A short retry window must leave time for the request itself. For the test connector use the shorter of the declared and receiver-supported retention periods, measured from the original intent to send. If either side does not guarantee a key, treat an interruption as uncertain without resending.

### Undoing

- The record keeps what the action changed, so [undo](../data/connector.md#undo) reverses that and nothing else.
- `action.undo` requires current permission for the declared undo action on the connection and fresh human proof. It records each attempt (including `drifted` refusals with the expected vs. actual diff) in an append-only `action_undo` record linked to the original run. If the outside system has changed since, it stops without mutating the provider and shows what differs.
- An `unknown` action must be settled before it can be undone.
- Actions that were successfully undone no longer trigger overlap holds or confirmations on later requests.

### Settling the unknown

- The connector may offer a way to look the action up (`action.lookup`, authorized under the same settlement permission as `action.show` and `action.settle`). Lookup returns structured provider state without modifying the outside system or settling the action automatically; a person still records the settlement decision with evidence.
- Settling needs its own permission. An agent can gather evidence and cannot settle.
- Canceling a run does not settle or hide its unknown actions.
- An authorized reviewer uses `action.show` to check the outside key, exact request and result. Read the result and any settlement together. An `unknown` result cannot include a later finding. `action.settle` requires its own grant on the connection and fresh proof. Record an evidence reference, not the evidence payload or a credential. A finding of `happened` also requires the receiver's result ID. Only an unknown answer can be settled. Save the finding, responder, audit event and wake-ups together.
- After manual review, ask the person behind each held request whether to proceed. Show confirmed earlier effects separately from blockers settled as absent. Include every overlapping request already admitted when the reviewer records the finding, even if it is queued or waiting for information or approval and has never seen the hold. An old approval cannot substitute for that release. A later request is not bound to an earlier finding of absence. An immediate refusal from the receiver releases the hold without adding this question.
- Older servers recorded only holds a worker saw. On the first upgrade, require release for every still-ready overlap with an earlier manual absence, even when it might have been requested later. There is no reliable record of admission order across the old transactions. If already sending, stop a retry for review when it lacks that release. Settlements during [restore review](../../architecture/backups.md#reviewing-an-external-restore) cover every pending action and do not start new holds.

## Acceptance scenario

Send a refund to a test system that counts what it accepts, and stop the server before the answer is saved. Restart, cancel the run and rerun it. The count stays at one, and the unknown action is visible throughout. Repeat with the rerun started before the server notices the first attempt was interrupted, and with the server stopped just before the request leaves.

## Open questions

- Should the platform always use `look_up` before an action with an overlap, to find refunds made directly in the outside system? It is safer, but slower, and some systems cannot search this way.
