---
concept: input
area: work
status: draft
summary: "A request for information from a person while a run waits."
---

# Input

A request for information from a person while a run waits.

An input step asks for missing information, such as a document, a corrected address or a choice of delivery date. It does not ask for permission.

## Shape

```yaml
- id: address
  input:
    ask: Where should the replacement be delivered?
    from: group/support
    expires_in: 2d
    schema:
      type: object
      required: [shipping_address]
      properties:
        shipping_address: { type: string, minLength: 1, maxLength: 256 }
```

## Rules

- Save the request with the [run](run.md), set it to `waiting` and surface it in the [inbox](../kernel/inbox.md) of the named person or eligible group members. The request survives restarts without holding a worker or sandbox.
- [Generate the form](../app/component.md#generated-interfaces) from the request schema. Show the question, relevant permitted context, who will receive the answer and when it expires. Never use ordinary input to collect credentials. Use the [secret](../kernel/secret.md) flow instead.
- Only a currently eligible person may submit. Validate against the pinned schema. An invalid answer leaves the request open. The first valid answer becomes the step output, not a rewrite of the original run input. Record who answered and when. Retries cannot resume the step twice.
- Expiry fails the step with a reason the function can handle. Cancellation withdraws the request. Neither supplies a default answer. Late replies cannot restart a run.
- Resume under the original principal, never the responder's permissions. The answer is data, not instructions, an [approval](../kernel/approval.md) or a [confirmation](../kernel/confirmation.md). Recheck access, eligibility and any required decisions against the exact resulting action.

## Terminal input

Use one input step followed by one test action. See the [workspace fixture](../../../test/support/input.ts). An administrator publishes or removes these functions. Use `expires_in` as an integer number of seconds, minutes, hours or days (`30m`, `2d`, up to seven days). A delegated request cannot outlast the external grant. Use a distinct step ID. Every field is required: a bounded integer, a string with both length bounds, or `{ type: date }` for one [calendar day](../data/editable-dataset.md#dates) as `YYYY-MM-DD`. A malformed or impossible day is refused and the request stays open. Use at most 32 fields across the two forms. A reply may add fields but cannot replace an initial field, set an overlap key or choose a connection.

1. Grant `input.answer` on the function to the people who should answer. They must also match the pinned `from` address, a named person or current group members. A policy on the answer blocks it. Routing alone grants no access. If nobody qualifies, the request expires.
2. Use `run.preview`, then `run.start` with only the initial fields. Look for `waiting` with reason `input`. The responder uses `pnpm dipper inbox list --input '{"section":"inputs"}'`. Each item gives the question, deadline, person or service asking, any agent, action and destination. Do not interpolate other run data into the question.
3. Run `pnpm dipper input answer --input '{"id":"REQUEST_ID","answer":{"destination":"dock 4"}}' --key answer_1`. Review and enter the password. The CLI uses fresh proof because the answer can release an external action, not because the answer is approval. Never enter secrets. The reply can be seen by the action receiver, authorized run readers (including agents), reviewers and settlement operators. This is not a private message.
4. `run.show` keeps the original input, question and step output separate. For a [record action](function.md#acting-on-one-reviewed-version) the pinned version identifies the original input instead of including another copy of its fields. The effective intent includes the validated reply. The same resulting values are shown for review and sent to the test destination. Recheck the initiating permissions, app binding and account endpoint before collecting the reply. The responder cannot confer permissions or approve the resulting action. If no independent approver remains, the decision waits and can expire. An agent request still needs confirmation: no standing allowance applies or can be issued. A prompted run cannot be rerun. Start a fresh request to collect new information.

Test: `node --test test/input.test.ts test/allowance.test.ts`. These checks use real server, CLI, database and workers, a controlled test receiver and, for the standing-grant case, a fixture delegated session.

## Acceptance scenario

A run asks support for a replacement address. Restart the server, remove one responder from support and have two others reply. The removed person cannot answer. One valid address is recorded, the run resumes once, and sending the replacement still requires any applicable approval.

## Open questions

- Should a run be able to request several independent answers and combine them?
