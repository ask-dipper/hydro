import {
  budgetDefinition,
  name,
  object,
  one,
  operation,
  requireAccess,
  Type,
  type Budget,
  type Subject,
  type Tx,
  type Workspace,
} from '@dipper/kernel'
import type { Run } from './store.ts'

const usageRow = object({
  charged: Type.Integer(),
  reserved: Type.Integer(),
})

export function periodKey(period: Budget['period'], timezone: string, at = new Date()): string {
  const formatted = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at)
  return period === 'daily' ? formatted : formatted.slice(0, 7)
}

function thresholdLimit(budget: Budget, at: number): number {
  return Math.floor((budget.amount * at) / 100)
}

export type BudgetCheck =
  | { kind: 'stop'; detail: string }
  | {
      kind: 'ok'
      approvals: string[]
      reservations: { budget: string; periodKey: string; amount: number }[]
    }

// Acquire advisory locks in sorted budget order so concurrent runs against
// overlapping budgets serialize atomically without deadlocking.
export async function checkBudgets(
  tx: Tx,
  workspace: Workspace,
  run: Run,
  subject: Subject,
): Promise<BudgetCheck> {
  const matching = workspace
    .budgets(subject, run.intent.action)
    .toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const approvals = new Set<string>()
  const reservations: { budget: string; periodKey: string; amount: number }[] = []
  const at = new Date()

  for (const budget of matching) {
    const raw = run.intent.input[budget.field]
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) continue
    const key = periodKey(budget.period, budget.timezone, at)
    await tx.query('select pg_advisory_xact_lock(hashtextextended($1,5))', [
      `budget:${budget.name}:${key}`,
    ])
    const { charged, reserved } = await one(
      tx,
      usageRow,
      `select
        coalesce(sum(case when state='charged' then charged else 0 end),0)::int as charged,
        coalesce(sum(case when state='reserved' then reserved else 0 end),0)::int as reserved
      from budget_reservation
      where budget=$1 and period_key=$2 and state in ('reserved','charged') and run<>$3`,
      [budget.name, key, run.id],
    )
    const used = charged + reserved
    const projected = used + raw
    for (const threshold of budget.thresholds) {
      const limit = thresholdLimit(budget, threshold.at)
      if (projected <= limit) continue
      if ('stop' in threshold) {
        return {
          kind: 'stop',
          detail: `Budget "${budget.name}" (${key}) limit ${limit} would be exceeded (used ${used}, requested ${raw}).`,
        }
      }
      if ('require_approval' in threshold) approvals.add(threshold.require_approval)
    }
    reservations.push({ budget: budget.name, periodKey: key, amount: raw })
  }

  return { kind: 'ok', approvals: [...approvals].sort(), reservations }
}

export async function reserveBudgets(
  tx: Tx,
  runId: string,
  reservations: { budget: string; periodKey: string; amount: number }[],
) {
  for (const r of reservations) {
    await tx.query(
      `insert into budget_reservation(run,budget,period_key,reserved,state)
      values ($1,$2,$3,$4,'reserved')
      on conflict (run,budget) do nothing`,
      [runId, r.budget, r.periodKey, r.amount],
    )
  }
}

export async function reconcileBudgets(
  tx: Tx,
  runId: string,
  state: 'happened' | 'did_not_happen' | 'unknown',
  actual?: number,
) {
  if (state === 'unknown') return
  if (state === 'happened') {
    await tx.query(
      `update budget_reservation
      set state='charged', charged=least(reserved, coalesce($2, reserved)), settled_at=clock_timestamp()
      where run=$1 and state='reserved'`,
      [runId, actual ?? null],
    )
    return
  }
  await tx.query(
    `update budget_reservation
    set state='released', charged=0, settled_at=clock_timestamp()
    where run=$1 and state='reserved'`,
    [runId],
  )
}

export const showBudget = operation({
  name: 'budget.show',
  description: 'Inspect current usage, active reservations and remaining capacity for a budget.',
  effect: 'read',
  input: object({ budget: name }),
  output: object({
    budget: name,
    action: Type.String(),
    field: name,
    period: Type.Union([Type.Literal('daily'), Type.Literal('monthly')]),
    period_key: Type.String(),
    timezone: Type.String(),
    limit: Type.Integer(),
    currency: Type.Union([Type.String(), Type.Null()]),
    charged: Type.Integer(),
    reserved: Type.Integer(),
    remaining: Type.Integer(),
  }),
  authorize({ workspace, person }, { budget }) {
    const def = workspace.get('budget/' + budget, budgetDefinition)
    requireAccess(def !== undefined)
    const allowed =
      workspace.allows(person, 'budget.read', 'budget/' + budget) ||
      def.applies_to.some((target) =>
        target.startsWith('group/')
          ? workspace.inGroup(person, target)
          : target === 'person/' + person,
      )
    requireAccess(allowed)
    return { target: 'budget/' + budget, def }
  },
  async execute({ tx }, _input, { def }) {
    const key = periodKey(def.period, def.timezone)
    const { charged, reserved } = await one(
      tx,
      usageRow,
      `select
        coalesce(sum(case when state='charged' then charged else 0 end),0)::int as charged,
        coalesce(sum(case when state='reserved' then reserved else 0 end),0)::int as reserved
      from budget_reservation
      where budget=$1 and period_key=$2 and state in ('reserved','charged')`,
      [def.name, key],
    )
    return {
      budget: def.name,
      action: def.action,
      field: def.field,
      period: def.period,
      period_key: key,
      timezone: def.timezone,
      limit: def.amount,
      currency: def.currency ?? null,
      charged,
      reserved,
      remaining: Math.max(0, def.amount - charged - reserved),
    }
  },
})
