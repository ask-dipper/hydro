---
concept: run
area: work
status: draft
summary: "One invocation of a function, from request to final result."
---

# Run

One invocation of a function, from request to final result.

## States

| State | Meaning |
|---|---|
| `queued` | Waiting for capacity |
| `running` | Doing work |
| `waiting` | Paused for time, a child run, [human input](input.md), a [confirmation](../kernel/confirmation.md) or an [approval](../kernel/approval.md) |
| `needs_review` | An [action record](action-record.md) is `unknown`, or needs an answer and has nobody to ask, here or in a child run |
| `succeeded` | Finished |
| `failed` | Stopped on an error |
| `canceled` | Stopped on request |

`succeeded`, `failed` and `canceled` are final.

## Rules

- A run records its function, Git commit, input, [principal](../kernel/operation.md#who-can-call), cause, steps, output, logs and cost.
- Track [usage and reservations](../kernel/budget.md) across the run and its children. Waiting for spending approval does not authorize further consumption.
- It uses the commit it started with, even if the function changes meanwhile.
- Completed steps survive a crash and are not repeated.
- A failed `read` step may retry automatically. External actions follow their [action record](action-record.md).
- Canceling stops new steps and cancels child runs. It does not undo finished work.
- A canceled run with an unknown action stays in `needs_review` until that is settled, then becomes `canceled`.
- Rerunning creates a new run linked to the original, and shows anything the original left unsettled.
- A [pipeline](../data/pipeline.md#who-can-see-a-build) build shows its logs and outputs to fewer people, because it reads data in full.
- For other functions, outputs and logs are visible to whoever started the run, and to [groups](../kernel/group.md) allowed to read runs of that function. They may contain data hidden elsewhere, so give that access with care.
- Each start may carry an idempotency key. The same key returns the same run.

## Single-action runs

For a function with one declared action, `run.start` saves the exact intent, requester, definition revision, outside key and start notification together. It returns the run ID without waiting for dispatch. `run.show` reports the state, decision history and observed outside result. The state, reason, input request and decisions must agree at one point in time. A reader racing the next step can see the old or the new state, never an input wait paired with a later approval request. A pending decision is not an accepted outside action. A human decision wakes the original run rather than starting another one.

`run.cancel` asks the worker to stop, withdraws open decisions and prevents further attempts. The owner or a person with cancellation permission can do this. It does not retract a request already released for delivery. An uncertain result remains visible to reviewers. `run.rerun` checks current permissions and inputs again before creating a linked request, with a fresh outside key. It refuses to move that request to a different action, overlap, connection, account or endpoint.

`run.list` returns recent run IDs, owners, function names, states and reasons for work the person can currently inspect, optionally filtered by function. It does not return inputs. Use `run.show` for the authorized details.

## Waiting from the terminal

`pnpm dipper run wait --input '{"run":"UUID"}' [--timeout SECONDS]` checks a run until it finishes or needs someone. The timeout is 1 to 3600 seconds, 300 by default. It is a CLI convenience, not an operation, and gives no extra access.

- It prints one JSON object. Only `succeeded` exits 0. `waiting`, `needs_review`, `failed` and `canceled` also stop the wait, but exit 1 with the state on stdout.
- `waiting` stops only for unanswered input, confirmation or approval. It keeps checking after an answer or while another delivery holds the run. A hold can clear without a decision. If the wait times out with `last_reason: held`, check the blocking run or ask a reviewer. Read the reason, then use `inbox.list` or `run.show`.
- Refusals, lost connections and unreadable replies stop at once with exit 1. They are not retried or reported as a timeout. A `timeout` also exits 1. After polling starts, errors include the last state and reason seen, or `null`.
- Ctrl+C exits 130. Neither it nor a timeout cancels the run.
- Every check is a separate, audited `run.show` limited to reads. Checks start half a second apart and slow to every 10 seconds, about 34 in five minutes. Use a shorter timeout, or `run.show` once, when that is too many.

## Execution priority

The platform assigns priority from the origin and kind of work. A workspace can limit capacity, not choose its own scheduler or promote work by labeling it urgent.

| Class | Work |
|---|---|
| `critical` | Platform recovery and essential maintenance only |
| `interactive` | A person waiting on an app, query or agent response |
| `background` | Scheduled reports, regular pipelines and unattended routines |
| `bulk` | Backfills, historical imports and large reprocessing jobs, even when started by a person |

- Child work and retries cannot promote themselves above their originating work. Resuming a run does not make it critical. Priority never bypasses access, approval, budgets or exclusive resource checks.
- Reserve interactive capacity where possible. Share available slots fairly across people and services, including agents acting for them. Give older queued work increasing preference within those limits so background and bulk work make progress even under steady interactive demand.
- Schedule server work, warehouse queries, sandboxes, model calls and connector requests against their own capacity. Enforce applicable concurrency, memory, request and token limits. Waiting on one resource must not tie up unrelated workers.
- Under pressure, delay bulk work first, then reduce background starts and queue expensive interactive work. If the queue is full, refuse new work before accepting it. Never silently drop accepted work or treat an interrupted outside action as a known failure.
- Show callers the constrained resource, reason and elapsed wait through the UI, CLI and agent tools. Show an estimated position only when meaningful, without revealing other callers' work. A queued request is already accepted; follow its status rather than submitting it again.

### Load scenario

Run a backfill and scheduled pipelines while people continuously open dashboards and one agent saturates its model allowance. Dashboard requests continue to complete, the pipelines and backfill advance, and the agent sees why its calls are queued.

## Resuming

A run may wait for days. When it continues, what to do comes from the past and permission comes from the present.

| Fixed when the run started | Checked again before each step |
|---|---|
| Function, code and environment | Whether the principal, and anyone it acts for, is active and has access |
| Input | Current [policy](../kernel/policy.md) and approval requirements |
| [Eligibility check](function.md#eligibility) definition, if any | Current eligibility before a write or outside action |
| Outside account | Whether the [connection](../data/connection.md) exists and still points to that account |

If a check fails, the step stops and says why. It never switches to another account. The run records the commit of its work and the commit of the policies used for each decision.

### Access changes between attempts

Activating a workspace checks the principal's grants for `run.start` on the pinned function and the connector operation on the pinned connection. A build also needs `dataset.build` on its output. When an agent made the request, the person still needs `agent.use` on that agent. Check a service's own grants, not those of its initiator.

If any of these grants is missing on unfinished work, `run.show` names the first such commit as `access_ended`. Do not ask for more input or approval. Stop at the next check, even if the grant has been restored. A person can request new work with their current permissions. This cannot recall an outside request: record a definite answer, or hold an interrupted send for review rather than retrying it.

This covers activations after the upgrade. It cannot spot an earlier loss and return of a grant. [Group approvals](../kernel/approval.md#rules) have separate withdrawal rules. Other limits, including app bindings, tool scopes and connection settings, are rechecked at use.

## Open questions

- How long are logs and step outputs kept?
