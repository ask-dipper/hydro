# Context and learning

Published notes reach people and agents beside function previews and confirmations, and never grant authority. Notes attached to data, metrics or dates do not arrive yet. Feedback, observations and learning are specified but not built.

[Evidence scale](README.md#evidence-scale) · [Acceptance cases](acceptance.md)

The chat demo includes a note, but its [recorded result](../../ROADMAP.md#give-the-built-in-and-external-agents-the-same-operation) does not say what it showed. No context row claims level 4 on that basis.

## Capabilities

| Capability | Level | Evidence and limits | Acceptance gap |
|---|---|---|---|
| [Refuse notes the platform cannot honor](../concepts/kernel/context.md#attachment) | 3 | The [definition](../../packages/kernel/src/context.ts) rejects dates, services, wildcards in the middle and links to other notes. [Unit tests](../../packages/kernel/test/context.test.ts) cover each, including an unsupported note already stored. | Propose such a note through the CLI and check that the error names the unsupported field. |
| [Deliver notes with a function](../concepts/kernel/context.md#delivery) | 3 | [Guidance](../../packages/work/src/guidance.ts) is added to `function.show`, previews and confirmations. [Workflow test](../../test/context.test.ts) changes a note while a decision waits and shows the new text. | Record a full CLI and MCP run that shows the same note to the same person. |
| [Deliver notes with data and metrics](../concepts/kernel/context.md#attachment) | 1 | The matcher [passes unit tests](../../packages/kernel/test/context.test.ts) for dataset addresses using injected access. The server only matches notes for `run.start`, and [resolves only function and connection addresses](../../packages/work/src/guidance.ts). From the code, an exact `dataset/orders` note is withheld from everyone, and [proposing it](../../packages/work/src/changes.ts) is refused as unreadable, even for an administrator. Not reproduced. | The spec's March outage note arrives with a `metric.query` result, and disappears for someone who cannot read the metric. |
| [Match a requested date range](../concepts/kernel/context.md#attachment) | 1 | `dates` is refused on purpose. | A March 4 query shows the outage note. A March 6 query does not. A request without dates does. |
| [Search and open notes](../concepts/kernel/context.md#terminal-workflow) | 3 | [Operations](../../packages/work/src/guidance.ts) match every word and rank title, summary, then text. [Unit](../../packages/kernel/test/context.test.ts) and [MCP](../../test/mcp.test.ts) tests. Plain text only, and each search scans all definitions. | Collect real searches that miss a relevant note before adding anything smarter. |
| [Hide restricted notes completely](../concepts/kernel/context.md#access) | 3 | Filtering happens before ranking, size and counts. [Follow-up 28 tests](../../test/context.test.ts) cover discovery, search, direct links, drafts and the inbox. An agent's function list narrows it further. | Repeat with row and column policies once notes attach to datasets. |
| [Stay within 8 KB](../concepts/kernel/context.md#delivery) | 3 | [Tests](../../packages/kernel/test/context.test.ts) keep the most specific note and shrink the rest to summaries, then a count. Measured in bytes. | On a workspace with real notes, count how often a relevant note is reduced to a count. |
| [Never act as permission](../concepts/kernel/context.md#rules) | 3 | A note saying "approved" cannot [confirm or lift a block](../../packages/kernel/test/context.test.ts), and [hostile ticket text](../../test/conversation.test.ts) cannot exceed standing permission. Hidden notes add no wait. | Repeat [follow-up 28](../architecture/pressure-test-follow-up.md#28-confuse-guidance-with-authority) with a truncated preview. |
| [Mark notes past review](../concepts/kernel/context.md#rules) | 3 | [Delivery](../../packages/kernel/src/context.ts) adds `outdated` after `review_by`, by UTC date. `context.show` returns neither the mark nor the date. | Opening an overdue note directly says it is overdue. Decide whether the workspace time zone applies. |
| [Record which version was delivered](../concepts/kernel/context.md#rules) | ? | [Audit events](../../packages/kernel/src/operation.ts) store the workspace revision, and chat keeps tool results. Delivered items carry no version, and no test reconstructs the note behind a past decision. | From one confirmation's audit event, recover the exact note text the person saw. |
| [Propose and publish notes](../concepts/kernel/context.md#rules) | 3 | Notes are protected definitions. Only an [administrator can publish](../../packages/work/src/patch.ts), and [agents cannot publish](../../test/delegation.test.ts) anything. A reviewer [cannot see a hidden note's draft](../../test/context.test.ts). | An agent proposes a new note and a person publishes it. Current tests only edit or remove notes. |
| [Save a private preference at once](../concepts/kernel/context.md#rules) | 1 | `visible_to` one person works, but that person cannot publish it without being an administrator. | Someone without publish access saves, edits and deletes their own note. Nobody else sees it, including in Git-backed review. |
| [Give feedback on a result](../concepts/kernel/feedback.md#giving-feedback) | 1 | No feedback record or operation found. Chat corrections steer one turn and are not feedback. | Flag one metric result from the CLI. The record names the author, target and version seen. |
| [Choose how far a correction reaches](../concepts/kernel/feedback.md#acting-on-it) | 1 | None of the three choices exists. [`change.propose`](../../packages/work/src/changes.ts) could carry the last one. | The spec's canceled-order case, once with **Just this time** and once with **Propose a change**. |
| [Resolve feedback with an owner](../concepts/kernel/feedback.md#acting-on-it) | 1 | The [inbox](../../packages/work/src/inbox.ts) holds decisions and input requests, not feedback. | The owner resolves an issue linked to a published change, without ever seeing the private chat. |
| [Derive observations from work](../concepts/kernel/observation.md#learning-from-work) | 1 | No observation store or [learning job](../architecture/learning.md#first-version) found. The `warehouse_observation` table records outside reads and is unrelated. | Refresh one report 500 times and replay a batch. Independent support stays at one author. |
| [Use an observation in an answer](../concepts/kernel/observation.md#using-observations) | 1 | No retrieval operation found. | An agent gives the published revenue, cites eight of ten reports that differ and labels that as inferred. |
| [Recompute evidence for each reader](../concepts/kernel/observation.md#access-and-forgetting) | 1 | No implementation found. Hidden-note filtering is a precedent, not evidence. | Hide three supporting reports from one reader. Their claim, counts and citations change or disappear. |
| [Turn evidence into a suggestion](../concepts/kernel/observation.md#from-evidence-to-action) | 1 | No suggestion found in the [inbox](../../packages/work/src/inbox.ts). | One suggestion opens a draft metric change. Publishing the correction withdraws it. |
| [Expire old evidence](../concepts/kernel/observation.md#open-questions) | 0 | Retention by source is an open question. | Decide defaults per source, then show that expired evidence leaves every count. |

## Production bar

From the specs:

- Every operation that names a readable object returns its matching notes, the same ones in the CLI, API, chat and MCP for the same access.
- A hidden note, report or piece of feedback changes no item, count, ranking or size that another person can observe.
- No note, feedback or observation ever satisfies a confirmation, approval or policy.
- The note behind any past decision can be recovered from its audit event.
- Learning adds no model call to the original work, and deterministic suggestions work with AI off.

Proposed, not in the specs:

- With 1,000 notes and 1,000 other definitions, matching adds under 50 ms at p95 to an operation on the target host.
- In 50 realistic questions written by a workspace owner, the relevant note is delivered or found in at least 45, with no restricted note shown.
- At least half of the first 20 suggestions lead to an accepted draft. Otherwise learning stays lookup only.
- Lost access or deleted evidence stops being served on the next request, without waiting for a nightly job.

Decisions still missing:

- Where private notes live. Git history is hard to erase, and review must not expose them.
- Which permission covers notes that steer a whole kind, group or agent. Today every note needs an administrator.
- Which operations may list feedback and observations, and what an administrator may see.
- When a new report reopens a resolved issue.
- Retention for feedback, observations and the evidence behind them.

Proposed order: notes on datasets and metrics, private notes, explicit feedback, then observations. Each step works without the next one.

## Verify

Run from the repository root with Docker running and dependencies installed. These use disposable databases and a loopback shop, with no outside account.

```sh
node --test packages/kernel/test/context.test.ts
node --test test/context.test.ts test/mcp.test.ts
node --test --test-name-pattern 'core 11|follow-ups 15 and 28' test/conversation.test.ts
pnpm demo:chat
```

Expect every test to pass. The chat demo prints the ticket as "guidance, not approval" beside the pending confirmation, then sends nothing until both people decide.

To confirm the gaps, search the source:

```sh
rg -n "guidanceFor\(" packages/work/src
rg -n "'feedback\.|'observation\." packages --glob '*.ts'
```

The first finds only previews, function details and pending decisions. The second finds nothing until feedback or observations are built.
