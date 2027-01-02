---
concept: budget
area: kernel
status: draft
summary: "A rule for how much of a resource may be consumed over a period and what happens at each threshold."
---

# Budget

A rule for how much of a resource may be consumed over a period and what happens at each threshold.

Usage measures consumption. A budget governs cumulative usage. An execution limit bounds one job, even if the budget has room.

## Shape

```yaml
kind: budget
name: marketing_ai
applies_to: [group/marketing]
resource: ai.cost
period: monthly
timezone: America/Denver
amount: 500
currency: USD
thresholds:
  - at: 80%
    notify: group/marketing
  - at: 100%
    require_approval: group/finance
```

A function can also declare tighter limits for each run:

```yaml
limits:
  duration: 30m
  memory: 2GB
  ai_cost: { amount: 5, currency: USD }
  warehouse_time: 10m
```

## Rules

### Usage

- Record usage even without a budget. Attribute each charge to its cause, including the workspace, principal, person or service represented, agent, conversation, run and parent work where applicable. A charge can count against several budgets but appears only once in workspace totals.
- Measure model input, cached and output tokens and cost; warehouse credits and execution time; sandbox CPU time, memory and duration; storage bytes; connector requests and rates; and run count, duration and concurrency. Distinguish totals from rates and peaks.
- Use the same resource names across providers. Keep the original units, price basis and currency. Label estimated, confirmed and unavailable amounts separately. Unknown cost is never zero. Changing providers does not reset a budget.
- Show authorized people and agents current usage, reservations, remaining capacity and the next reset while work is running. Do not expose other people's restricted work through the breakdown.

### Enforcement

- Budgets are optional. A budget covers the workspace or named people, groups, services or agents. All matching budgets apply. Daily and monthly periods follow the declared time zone.
- `notify` continues work and notifies the named recipients once per threshold per period. `require_approval` pauses before exceeding the allowance. `stop` refuses additional consumption. A stop cannot be overridden by approving a different budget.
- The platform supplies default execution limits. Workspace, function and agent limits can tighten them. Child work shares its parent's remaining allowance; splitting a job never multiplies it. Reaching a limit stops further consumption safely, without discarding results or abandoning uncertain [actions](../work/action-record.md).
- Enforce a strict ceiling only when the platform can bound the charge before starting or interrupt consumption at the limit. Refuse a hard ceiling for unbounded costs, such as delayed attribution from shared warehouse compute. Offer estimates, notifications and enforceable time or capacity limits instead.

### Initial conversation limits

- Allow two active turns per person, including waits, and four simultaneous steps on the server. A turn has at most 12 model attempts, 24 tool calls, and stops early (`denial_limit`) after 3 consecutive or 6 total permission denials (`forbidden` / `blocked`). A single reply can request at most eight tools. Count interrupted attempts.
- Allow 90 seconds per model call, up to 256 KiB of serialized model input and 128 KiB per saved reply. Shorten tool results over 16 KiB before saving. Limit a conversation to 64 messages from the person and each message to 8,192 characters.
- These are execution limits, not a cumulative budget or a guarantee of price. The first host does not enforce monthly spend.

### Concurrent work

- Before starting chargeable work, reserve capacity against all applicable enforced budgets in one atomic decision. For hard ceilings reserve a guaranteed upper bound, not an average estimate. If capacity is temporarily reserved elsewhere, wait or refuse without spending it twice. Action budgets (`kind: budget` targeting an `action` and integer `field` over a `daily` or `monthly` period in a declared `timezone`) enforce `stop` and `require_approval` thresholds before send and expose live totals via `budget.show`.
- Give each reservation a stable identity. A restart or retry of the same accounting step must not reserve or charge twice. Account separately for genuinely billable retries. Reconcile against actual usage and release unused capacity. Cancellation or a crash alone does not prove an outside charge was avoided.
- Keep unresolved reservations across restarts and period boundaries. Reconcile against the original period. Reserve new work in the current period.

### Additional spending

- Send the designated approvers an [inbox](inbox.md) request showing the work, budget, consumption, proposed extra amount and expiry. Explain which amounts are estimates.
- Record the person's [approval](approval.md) for that exact increase, budget, work and period. It neither edits the ongoing budget nor authorizes the underlying business action. On resumption, check current access and all budgets again. Refusal or expiry stops the affected step with a reason.

## Acceptance scenario

With $10 left, five simultaneous jobs each need a $5 reservation. At most two start. One spends $3, releasing $2. Restart before settlement is acknowledged. The job is charged once and $2 is still free, not $5. A $5 increase approved for a third job cannot fund another job or bypass a workspace stop.

## Open questions

- Which execution limits should a new workspace start with?
- How should shared compute costs be apportioned when several workloads run at once?
