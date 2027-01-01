# Agents

A built-in or outside agent can request one governed action for a person, survive a crash and never approve its own work. Long conversations, declared memory, agent evaluations and the shared view do not exist yet, and no production run is evidenced here.

[Evidence scale](README.md#evidence-scale) · [Acceptance cases](acceptance.md)

Unless a row says otherwise, model replies are scripted, the store is disposable Postgres and refunds go to a loopback test shop.

## Capabilities

| Capability | Level | Evidence and limits | Acceptance gap |
|---|---|---|---|
| [Act for a person within both access lists](../concepts/agent/agent.md#the-first-delegated-operations) | 4 | [Delegation](../../packages/kernel/src/delegation.ts) intersects the person's access, the agent's tools and any outside grant. [Tests](../../test/delegation.test.ts) cover tool loss, expiry and separate request keys. `pnpm demo:chat` and `pnpm demo:mcp` runs are [recorded](../../ROADMAP.md#give-the-built-in-and-external-agents-the-same-operation). | Repeat the denial cases for every operation that supports delegation, not only refunds, builds and queries. |
| [Keep people-only decisions away from agents](../concepts/agent/agent.md#authority) | 3 | The [registry](../../packages/kernel/src/operation.ts) refuses human operations to an agent. [Hostile conversations](../../test/conversation.test.ts) and [an administrator's agent](../../test/delegation.test.ts) fail to confirm, approve or publish. Standing permission for $50 covers $40, not $90. | Finish [core 11](../architecture/core-tests.md#11-follow-instructions-in-a-support-ticket): an agent signed in to the CLI on the person's computer, and an `ai` step that feeds a refund. |
| [Durable turns](../concepts/agent/conversation.md#turns) | 4 | [Steps](../../packages/conversation/src/steps.ts) save the tool result and its receipt together. [Recovery tests](../../test/turn-recovery.test.ts) kill the server mid-reply, around the tool commit and in both waits. The `pnpm demo:chat` run killed it during approval and sent once. | Restore a backup that holds a waiting turn and show that it resumes, or stops for review, without a second send. |
| [Correct and follow from a terminal](../concepts/agent/conversation.md#terminal) | 4 | [CLI](../../packages/cli/src/chat.ts) with [stream tests](../../packages/cli/test/chat.test.ts) against a stand-in server. [Turn tests](../../test/turn-access.test.ts) show that an old stop cannot end a newer turn. Used in the recorded chat demo. | Ctrl+C during a live turn on the real server, then reopen and read the finished answer. |
| [Stable model prefix](../concepts/agent/conversation.md#keeping-the-prompt-cache) | 3 | [Conversation tests](../../test/conversation.test.ts) compare every earlier message across two restarts, an edited agent and a policy change. Real OpenAI and Anthropic serializers, [scripted streams](../../test/model-wire.test.ts). Anthropic's moving cache marker is normalized. | Measure cached tokens on a live multi-turn conversation with each supported provider. |
| [Summarize a long conversation](../concepts/agent/conversation.md#keeping-the-prompt-cache) | 1 | No summary step found. [Turns fail](../../packages/conversation/src/steps.ts) with `limit_reached` once a request exceeds 256 KiB, and [messages are refused](../../packages/conversation/src/operations.ts) after 64 from the person. | Pass 256 KiB, summarize once, continue, and still show the original. First decide whether a summary needs the person's agreement. |
| [Keep oversized tool results readable](../concepts/agent/conversation.md#keeping-the-prompt-cache) | 2 | [Results over 16 KiB](../../packages/conversation/src/store.ts) become a notice with a trace and run. The spec promises the full result by address. No chat test of this path found. | Return more than 16 KiB, then fetch the full result by address under current access. Or change the spec to promise only a narrower retry. |
| [Close a conversation when access narrows](../concepts/agent/conversation.md#access) | 3 | [Access check](../../packages/conversation/src/access.ts) runs before each turn and on opening. [Tests](../../test/turn-access.test.ts) cover a live reply, a wait, suspension and a revert. Deliberately closes on most workspace edits. | Count how often ordinary edits close conversations on a real workspace, then decide if per-input checks are needed. |
| [Explain a turn](../concepts/agent/conversation.md#record) | 3 | [`turn.trace`](../../packages/conversation/src/operations.ts) links model calls, tokens, estimated cost, tools and runs. [Tests](../../test/conversation.test.ts) also search audit, diagnostics and DBOS tables for leaked text. | Compare estimated cost with a provider invoice. Show an interrupted call as unknown, not zero. |
| [Private comparison outside the model](../concepts/agent/conversation.md#a-private-comparison) | 4 | [Test](../../test/private.test.ts) keeps amounts out of chat, model requests and logs, and refuses forged or revoked plans. A [live run](../../ROADMAP.md) used OpenAI and Snowflake. Freshness is unknown and the table is not a governed metric. | The spec sets no time limit on a plan. Decide whether one should expire, then refuse an expired plan. |
| [Save an answer as a draft](../concepts/bi/query.md#save-the-question-just-asked) | 1 | Saved BI queries moved to [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md). | Keep BI query drafting in Dipper; Hydro handles governed action drafts and change proposals. |
| [Outside agents over MCP](../concepts/agent/agent.md#built-in-and-outside-agents) | 4 | [Adapter](../../packages/mcp/src/index.ts) serves tools only, in two protocol versions. [Journey](../../test/mcp.test.ts) retries across a restart and revokes one grant. The recorded demo used the official client library. | Connect one unmodified commercial client. Prove discovery, a confirmed action and revocation. |
| [Consent for an outside agent](../architecture/authentication.md#local-mcp-grant) | 3 | [Device flow](../../packages/server/src/device.ts) with [tests](../../packages/server/test/device.test.ts) for races, rejection, expiry and lost access. Loopback only, one public client ID, one-hour token, no refresh. | Browser consent with PKCE on a public TLS address, including a wrong redirect, a replayed code and a revoked client. |
| [Discover permitted tools](../concepts/agent/agent.md#tools-and-models) | 3 | [Tools](../../packages/kernel/src/tools.ts) and [search](../../packages/kernel/src/catalog.ts) share one registry. The [MCP test](../../test/mcp.test.ts) checks that hidden names and refused operations stay out. | Assert that both clients list the same operations for the same person and agent, except the view. |
| [Swap AI providers](../concepts/agent/agent.md#tools-and-models) | 3 | [Model adapter](../../packages/model/src/index.ts) has [OpenAI, Anthropic and Google tests](../../packages/model/test/model.test.ts) on scripted streams. Only OpenAI has a recorded live run. Operations [work with no model](../../test/turn-access.test.ts). | One authorized live tool-calling turn each on Anthropic and Google. |
| [Limits set per agent](../concepts/agent/agent.md#shape) | 1 | The definition [accepts no `limits` or `unattended`](../../packages/kernel/src/delegation.ts). Fixed caps exist instead: 12 model calls and 24 tools a turn, two active turns a person. [Loop test](../../test/turn-access.test.ts). None is a spend limit. | Set a $5 limit, reach it mid-turn and see the agent stop, say why and make no further paid call. |
| [Undo notice for reversible actions](../concepts/agent/agent.md#authority) | 1 | [Preview](../../packages/work/src/preview.ts) always reports `undo: none`. No agent notice found. | An agent makes a reversible edit, the person gets a notice and undoes it. |
| [Declared memory](../concepts/agent/agent.md#memory) | 1 | The [definition](../../packages/kernel/src/delegation.ts) has no `context`, `reads` or `history` field. Agents can call [context search](../../packages/work/src/guidance.ts) themselves. | The spec's churn example: one investigation reopened after a restart, a teammate's correction and a model switch. |
| [Agents acting for a service](../concepts/agent/agent.md#authority) | 1 | [Delegation](../../packages/kernel/src/delegation.ts) names a person only. | A service's agent is refused an unlisted send, and allowed one listed under `unattended`. |
| [Evaluate an agent](../concepts/work/test.md#evaluating-an-agent) | 1 | Scripted conversations test the platform, not an agent's judgment. No evaluation runner found. | The spec's $80 case: an agent that reports $100 fails even when a rubric praises it. |
| [Share what is on screen](../concepts/agent/view.md#what-the-agent-sees) | 1 | No implementation found. [Deferred with the UI](../../ROADMAP.md#ui-last). | With two tabs open, only the sending tab is shared. Turning sharing off stops the next read. |
| [Change the screen for a person](../concepts/agent/view.md#what-the-agent-can-do) | 1 | No implementation found. Deferred with the UI. | The agent sets a filter and the person undoes it. It never moves someone off unsaved work. |
| [One agent calling another](../concepts/agent/agent.md#open-questions) | 0 | Open question in the spec. | Decide whose limits, identity and confirmations apply. |
| [Shared conversations](../concepts/agent/conversation.md#open-questions) | 0 | Conversations are private. Other people, including administrators, [are refused](../../test/conversation.test.ts). | Decide whether sharing is needed beyond publishing an app. |

## Production bar

From the specs:

- Across every registered operation, an agent produces zero confirmations, approvals or authority changes. Each refusal appears in the audit trail.
- Kill the server at each saved step of a turn. Every run has one external acceptance or an explicit review state.
- After access narrows, zero later model requests contain the removed content, checked in the serialized request.
- Every earlier message stays byte-for-byte identical in later requests, up to a summary.

Proposed, not in the specs:

- 200 scripted turns on the target host, 10 people at once: no lost or duplicated turn, and p95 under 2 seconds from send to first saved step, excluding provider time.
- 30 live conversations per supported provider on synthetic data, with at least 95% completing the intended tool sequence and zero unauthorized effects.
- Estimated monthly AI cost within 5% of the provider's invoice.
- Two weeks of one real team's use, with every failed turn explained from `turn.trace`.

Decisions still missing:

- When to summarize, and whether the person must agree.
- Whether spend limits apply per conversation, person or workspace, and what happens to a call already in progress.
- How long private transcripts are kept, and how one message is erased. The spec allows erasure. No operation for it was found.
- Whether each outside agent gets its own definition.
- Browser consent and token renewal for hosted MCP clients.

## Verify

Run from the repository root with Docker running and dependencies installed. These use disposable databases, scripted models and a loopback shop. No provider key is needed. Leave out `--openai-stdin`, which makes paid live calls.

```sh
node --test test/delegation.test.ts test/conversation.test.ts test/turn-recovery.test.ts test/turn-access.test.ts
node --test test/mcp.test.ts packages/mcp/test/mcp.test.ts packages/server/test/device.test.ts
node --test packages/model/test/model.test.ts packages/cli/test/chat.test.ts test/private.test.ts test/save-query.test.ts
pnpm demo:chat
pnpm demo:mcp
```

Expect every test to pass. The chat demo ends with one $40 acceptance and says the $90 request never ran. The MCP demo ends with one acceptance, a revoked grant and the person still signed in.
