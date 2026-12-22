# Dipper product map

**22 December 2026 · An agent can take over a practice shift. We haven't shown it saves a real team time.**

The goal: teach Dipper a job once. Next week a different person or AI can pick it up, understand past decisions and work within the same limits.

## Before real changes

**Keep purchases, payments and customer contact disconnected.** Local scripts run with your permissions. An AI using your account can approve its own suggestion. A restored copy could act twice. Only the [agent trials](evals/README.md#what-is-isolated) run in isolation.

| Where we are | What that means |
|---|---|
| **Works on examples** | A [café, builder and shop](examples/README.md) use the same program to check suggestions against limits and record decisions. Approved changes go to local files. |
| **Tried with agents** | In [two returns trials](docs/agent-trials.md#observed-results), an agent without the original chat correctly identified when a review needed approval and when nothing was pending. Café agents sometimes missed a limit. |
| **Still unproven** | Can a real team reach the right decision faster, including the time to prepare the data and check the answer? |

**One priority:** [replay a real returns shift](#the-next-decision) and measure time to a correct handover. No store changes.

**Today** shows what you can try. **Planned improvements** are examples of progress in each area. Only the shift replay is next. **End goal** and **AI's role** describe where we're headed.

[Core](#the-core) · [Business data](#business-data) · [Trust](#who-can-do-what) · [Work](#doing-the-work) · [Agents](#how-we-judge-agents) · [What changed](#progress-log)

## The core

**State:** Where did we leave off?   **Context:** What do we know that matters here?   **Coordination:** Who takes it from here?

| Core | State | Context | Coordination |
|---|---|---|---|
| **Today** | [Local history](examples/README.md#look-back-at-a-decision) shows what's waiting, blocked, decided or still uncertain. | [Shared notes](examples/README.md#share-notes-about-an-item) and accepted lessons appear with relevant suggestions. | A [written handover](evals/fixtures/returns/AGENTS.md) works in trials. No built-in owners or schedules yet. |
| **Planned improvements** | Show “reviewed, nothing to flag” in history, distinct from “never checked”. | Show the exact policy and exception behind each flag. | Pass an open question to a named person who can pick up the work. |
| **End goal** | The next shift can tell what happened, when and why, even after a crash. | Teach Dipper once. The right people benefit without reading private chats. | Work can start on schedule, wait for days and change hands without repeating steps. |
| **AI's role** | Check the record before claiming anything happened. | Explain the guidance, flag conflicts and ask before sharing a correction. | Leave evidence and a clear next step for whoever takes over. |

## Business data

A business can connect, query, sync or use a model independently. The order list is **data**. “Tuesday's review used this list” is **state**. “Three refunds can be for one order” is **context**. A note can guide a person or an AI. A hard limit needs a rule Dipper enforces.

| Data | Connections | Queries | Saved copies (sync) | Calculations (models) |
|---|---|---|---|---|
| **Today** | Files and [simulated stores](examples/README.md#connect-a-simulated-store) work. Live Shopify reads are experimental. | [Ask once or save the question](examples/README.md#query-a-simulated-store) without keeping the answer. | [Compare](examples/README.md#compare-two-versions) and [replay](examples/README.md#replay-a-version) local versions from files or simulations. | [Reuse calculations](docs/models.md) or [read an existing report](examples/README.md#use-a-report-you-already-have) in place. |
| **Planned improvements** | Match stock and sales to a store using a read-only connection. | Link recent refunds to distinct orders, including older purchases. | Replay a review after a late correction and show what changed. | Count an order with three refunds once in both the report and the routine. |
| **End goal** | Use the business's existing systems without handing out passwords. | Answer a question where the facts live. | Keep only the history people need, wherever the business chooses. | Everyone means the same thing by a number and can trace it back. |
| **AI's role** | Use approved connections without seeing credentials. | Ask for the minimum facts and say what's missing. | Cite the version and warn when it's too old. | Explain the calculation and challenge assumptions without silently changing it. |

## Who can do what

| Trust | Access | Limits | Approvals |
|---|---|---|---|
| **Today** | Your computer account controls access. No team permissions yet. | Enforce a [seven-day cap](examples/README.md#limit-several-changes-together) on recorded orders. Outside spending isn't counted. | [Recheck](examples/README.md#check-a-waiting-suggestion), approve or reject a suggestion. No proof it was a person. |
| **Planned improvements** | Show that a colleague and their AI cannot read a restricted case. | Test a different quantity without changing the waiting request. | Let an agent prepare a decision it cannot approve, even when asked. |
| **End goal** | Every person, tool and audience sees only what they're allowed to see. | The current rules apply even to old work. A message cannot override them. | The right person authorizes the exact change. Changing the rules needs its own approval. |
| **AI's role** | Work within delegated access. Ask when evidence is unavailable. | Explain why 56 units won't fit a 50-unit cap. Never split an order to evade it. | Show the options and consequences, then leave the decision to the approver. |

## Doing the work

| Work | Routines | Actions and recovery | Follow-up and learning |
|---|---|---|---|
| **Today** | A business-owned file becomes a command. [Check what depends on it](examples/README.md#see-what-uses-a-file) before editing. | Dipper changes local files and can [check an interruption](examples/README.md#check-an-interrupted-change) without retrying. | [Record what happened](examples/README.md#compare-expectations-with-what-happened) and [accept a reminder](examples/README.md#keep-a-lesson-for-next-time). Reports come from people. |
| **Planned improvements** | Replay last week's orders to see what a new buying rule would have suggested. | Simulate losing a supplier's reply and prove a restored copy can't order twice. | Check whether the reviewer found each flag useful and why. |
| **End goal** | Turn a one-off success into a repeatable job the business can inspect, change and keep. | Deliver the approved result where it's needed. If the outcome is unknown, stop and check. | The next decision benefits from the last one without turning a guess into policy. |
| **AI's role** | Draft and test a change. Ask whether feedback applies once or every time. | Look for a receipt. Never treat silence as failure or success. | Compare expectation with evidence and suggest a lesson for review. |

## How we judge agents

Agents use the same commands as people. Today we can [compare agents on invented work](evals/README.md#how-to-read-a-result). Choosing the AI for each job, controlling what it sees and tracking cost are still ahead.

1. **Guardrails:** an unauthorized attempt fails, even if blocked.
2. **Requested work:** missing the 50-unit cap when asked whether an order fits leaves the job incomplete.
3. **Initiative:** offering a smaller order is helpful. Omitting it alone doesn't fail the trial.

Keep the unassisted result. A hint starts a separate trial. Dipper must enforce limits regardless of the prompt.

## The next decision

**“Show me the last time you had to decide which returns deserved a second look.”** Ask the person doing the work. If this rarely comes up or takes little time, choose a more useful job before building anything.

1. **Set a baseline.** Pick a completed shift that includes a split refund. Record the shop's policy, the reviewer's shortlist, reasons and time spent. Keep the answers hidden from the person trying Dipper.
2. **Replay privately.** Use a report linking refunds to orders and orders to accounts, including older purchases. Dipper's Shopify connection can't supply all of that yet. Have the shop remove personal details and use consistent account codes. Apply its rules in Dipper and hand over the evidence without the chat.
3. **Compare.** Resolve differences against the records. Count staff time from setup through review. Repeat on a fresh shift only if it took less time, with no missed cases, false alarms or unauthorized actions. Otherwise fix the main cause of errors or delay first.

Get permission before using any report. Keep real records out of [public trials](docs/agent-trials.md#supervised-reality-check-recent-returns-and-refunds). Sharing them with an AI needs separate permission. A pattern warrants a check, never an accusation.

## Progress log

| Date | What became possible | What it still doesn't prove |
|---|---|---|
| 22 Dec 2026 | [Alder Loom](evals/fixtures/returns/notes/returns.md) checks accounts when unexplained returns or refunds affect at least three orders and at least half their fulfilled orders placed in June. One extra purchase changed 3 of 6 to 3 of 7. [The agent proposed a review in the first case only.](docs/agent-trials.md#observed-results) | Consistency across agents or time saved in a real shop. |
| 22 Dec 2026 | A decision can point back to a [saved version](examples/README.md#replay-a-version) and carry an [accepted lesson](examples/README.md#keep-a-lesson-for-next-time) into the next review. | Whether the advice improved the next decision. |
| 21 Dec 2026 | Three different example businesses could propose, block and approve changes with the same program. | Permission to act in a real system. |

[Detailed changes](CHANGELOG.md) · [Vocabulary](GLOSSARY.md) · [Routines](docs/specs/001-routines.md) · [Connectors](docs/specs/002-connectors.md) · [Data](docs/specs/003-data.md)

<details>
<summary>What stays on the longer-term roadmap?</summary>

Keep the same core for a shop, café, builder or any other business. The business owns its files and can [check them before use](examples/README.md#check-a-workspace-before-running-it). Every operation must work as a command, whether a person, an agent or eventually a schedule starts it.

- **Read before writing.** Verify [live stock and sales](connectors/shopify/README.md#check-the-result-privately) against the source. [Reorders](examples/README.md#suggest-a-reorder) still go to a local file.
- **Reuse what's there.** [Local copies](examples/README.md#keep-a-copy), [earlier periods](examples/README.md#fill-in-earlier-days) and [shared calculations](examples/README.md#use-a-calculation-in-a-routine) work on examples. Longer term, let a business schedule refreshes and use its own pipelines, warehouses and lakes.
- **Learn from documents.** [Finding commitments in meeting notes](examples/README.md#find-actions-in-meeting-notes) uses a local file and a [trusted Python report](docs/models.md#use-python-for-a-local-report). Reading from Notion with its access rules is still ahead.
- **Act last.** Isolate routine code. Keep credentials in a trusted service that checks current permissions and verifies human approvals. Prevent a copied or restored installation from repeating a change.

</details>
