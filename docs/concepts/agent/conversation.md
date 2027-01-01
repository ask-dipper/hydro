---
concept: conversation
area: agent
status: draft
summary: "A durable exchange between a person and an agent."
---

# Conversation

A durable exchange between a person and an agent.

## Turns

A turn starts with a message and ends when the agent answers, fails or is stopped. It may pause for a [run](../work/run.md) or an [approval](../kernel/approval.md).

- One turn runs at a time. A message sent during a turn reaches the agent at its next step, so people can correct it midway.
- Stopping a turn keeps everything finished so far. Runs it started continue unless the person cancels them.
- Closing the browser changes nothing. Reopening the conversation shows the work so far and continues live.
- If a reply is interrupted by a crash, it is generated again and replaces the partial one.

### Terminal

- `dipper chat` reads one message from a prompt or pipe and starts a private conversation with `helper`. Select another agent with `--agent NAME`. Use `--conversation ID` to reopen and add `--message -` to send a correction or start the next turn. No page is required.
- The CLI prints the send key before submitting. Retry the same message with `--key KEY` if the reply was lost. It prints JSON lines for events and state. Append `partial` text, replace it on `replace`, and discard it when the complete answer arrives. A `reset` replaces the displayed history.
- A correction replaces an unfinished answer and skips tools not yet called. A submitted run continues. A message sent while waiting interrupts the wait, not the run. Answers to inbox questions still require the separate decision command.
- Without `--follow`, the CLI returns at a wait. Ctrl+C stops watching only. Find the conversation and current turn with `conversation.list`. To stop the agent, give `conversation.stop` both IDs. Retrying an old stop cannot stop a newer turn.

### A private comparison

A person may want the [warehouse comparison](../data/connection.md#external-order-comparison) without giving an agent the results. Grant `warehouse.plan` on `workspace/current` and include it in the agent's tools. The one supported request is `{"measure":"order_subtotal","day":"yesterday","compare":"prior_week"}`. No query, credentials, warehouse alias or values in this tool. A successful result includes its audit trace as `request`. It is not evidence of a read.

- To see the numbers, run `pnpm dipper chat --private-warehouse private_orders --message 'Compare sales yesterday with the same weekday last week.'` in a private terminal. The person selects the connection. After an answered turn with exactly one successful plan, the CLI separately calls `warehouse.compare` as that person. Only a tool receipt after this message on the answered turn counts. Corrections reuse a turn, so the CLI requests the one-based person message number with `include_position: true`. A later message cancels the prior opt-in, even with identical text. Model prose, older turns and a wait do not count. No opt-in means no automatic read.
- A `private` line on **stdout** is not agent text. It contains unfiltered amounts, the reporting dates, definition, source connection and uncertainty. It goes neither into the conversation nor to the model. Do not pipe this command to an agent, log it or paste the results back into chat. There is no independent time limit on a plan. Yesterday is relative to the reporting zone at open time. A retry is a fresh observation, not the same snapshot.
- The same plan is available over MCP. Keep the result out of the client. As the same person in a separate terminal: `pnpm dipper warehouse compare --input '{"connection":"private_orders","request":"PLAN_TRACE"}' --effect-limit read`. The trace links the read but grants no authority. Dipper rechecks the original actor, delegation, workspace revision and plan permission as well as the person's separate warehouse grants. Keep the two audit traces linked without copying the amounts. Grant revocation voids an external plan.
- The terminal computes the comparison through the service, not the model. It does not turn an unverified external table into a published metric. No private result is available to `query.propose`.

## Record

- Messages, tool calls and results are saved as they happen. A restart does not lose work. For a successful `change.propose` or `query.propose`, use the `change` ID on the CLI tool event to inspect the draft. It comes from the operation receipt, never from generated prose.
- The run is the record of the work. The conversation links to it and does not copy its state.
- An approval is a recorded decision, not a message that says "yes".

- `conversation.start` and `conversation.message` can send data to a model and are external operations. `conversation.show` is the owner's live record. `turn.trace` links it to tool operations, outcomes and runs. It shows each model attempt, latency, uncached input tokens, cached tokens, output tokens and estimated USD when known. Never show private reasoning, provider-native messages or credentials.

## Inline results

- An answer can include live [components](../app/component.md), such as a chart, table or pivot. The person and agent can [explore](../app/exploration.md) the same working result without creating an app.
- Keep the original answer intact. Send subsequent edits and refreshes as new results. Recheck access when reopening or refreshing a result.
- Moving a result into an app draft carries its query, filters and presentation, not the private transcript or permission to read the data.

## Keeping the prompt cache

AI providers charge much less for the start of a request when it matches an earlier one. Every turn resends the conversation, so what was already sent must stay identical.

- What the model receives is saved exactly as sent and only ever added to. It is never rebuilt, reordered or trimmed.
- Stable content comes first: tools, then instructions from the platform, the workspace, the agent and the person.
- Anything that changes goes in the newest message or result. That includes the time, the [view](view.md) and attached [context](../kernel/context.md).
- A conversation keeps the instructions it started with. Later edits are added as an update.
- Large results are shortened before they are saved. The full result stays available by address.
- A long conversation is summarized rarely and in one large step, because each time costs a full resend. People can still read the original.
- Changing the model or its thinking level starts a new cache, so people are told before switching in a long conversation.
- Erasing a message for privacy or security is always allowed, whatever it does to the cache.

Long pauses can outlast the provider's cache. That is an accepted cost.

## Access

- Each message acts with its sender's current access.
- Conversations are private to the person who started them. To share results, publish an [app](../app/app.md).
- A conversation lists the datasets and columns its queries read. If the person loses access to any of them, it closes and they can start a new one. This is checked at each turn and each time it is opened.

For the first headless release, close the conversation if any workspace edit could have changed what the agent may read. This includes group, role, context, function and tool changes. The agent's instruction text and approval-only action policies are exceptions. Suspension closes the person's conversations. Restoring the old version or reactivating the person does not reopen them. Closed conversations retain identifiers and state in the owner's list but not readable content. This deliberately closes more conversations than a per-input check would.

## Acceptance scenario

Hold a long conversation with several tool calls, an approval, a policy change and an edited agent definition. Restart the server twice along the way. Everything sent to the model earlier is byte-for-byte the same in every later request, up to a summary.

## Open questions

- What would sharing need? Participants may differ in what they can see, and the model must not pass one person's data to another.
- Does a summary need the person's agreement, or only a visible marker?
