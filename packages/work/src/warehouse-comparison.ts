import { warehouseConnector } from '@dipper/connectors'
import { compareDays, reportingWindow } from '@dipper/calendar'
import { name, object, outsideRead, Refusal, requireAccess, Type, uuid } from '@dipper/kernel'
import { compareAmounts } from './compare.ts'
import { verifyPlan } from './warehouse-plan.ts'
import type { Probes } from './connection.ts'
import { connection } from './definition.ts'

const optional = Type.Union([Type.String(), Type.Null()])
const period = object({
  day: Type.String(),
  start: Type.String(),
  end: Type.String(),
  total: optional,
})
const comparison = object({
  connection: Type.String(),
  revision: Type.String(),
  governed: Type.Literal(false),
  freshness: Type.Literal('unknown'),
  definition: Type.String(),
  observed_at: Type.String(),
  statement: uuid,
  timezone: Type.String(),
  currency: Type.String(),
  previous: period,
  yesterday: period,
  delta: optional,
  percent: optional,
})

function boundary(day: string, timezone: string) {
  const next = Temporal.PlainDate.from(day).add({ days: 1 }).toString()
  const { start, end } = reportingWindow(day, next, timezone)
  return { start: new Date(start).toISOString(), end: new Date(end).toISOString() }
}

// Read-only, human-only and host-bound. This is not a metric or a statement
// about how much of either day reached the external warehouse.
export function warehouseComparison(probes: Probes) {
  return outsideRead({
    name: 'warehouse.compare',
    description:
      'Compare two local days of order subtotals on a fixed external table. Ungoverned: all channels the warehouse role can read. No freshness guarantee.',
    input: object({ connection: name, request: Type.Optional(uuid) }),
    output: comparison,
    async authorize(call, input) {
      const { workspace, person, trace } = call
      if (input.request) await verifyPlan(call, input.request)
      const target = 'connection/' + input.connection
      requireAccess(
        workspace.explicit(person, 'warehouse.compare', target) &&
          workspace.allows(person, 'connection.test', target),
      )
      if (
        ['warehouse.compare', 'connection.test'].some((op) => workspace.policies(op, target).length)
      )
        throw new Refusal('blocked')
      const selected = workspace.get(target, connection)
      requireAccess(selected !== undefined)
      const config =
        selected.connector === warehouseConnector.connector
          ? probes.get(warehouseConnector.connector + '/' + selected.account)?.comparison
          : undefined
      if (!config) throw new Refusal('blocked')
      const { timezone, currency } = config
      const { yesterday, previous } = compareDays(Temporal.Now.instant().toString(), timezone)
      const days = {
        yesterday: boundary(yesterday, timezone),
        previous: boundary(previous, timezone),
      }
      return {
        target,
        revision: workspace.revision,
        trace,
        config,
        timezone,
        currency,
        yesterday,
        previous,
        days,
        readStamp: JSON.stringify([days, timezone, currency]),
      }
    },
    async read({ target, revision, trace, config, timezone, currency, yesterday, previous, days }) {
      const result = await config.read(trace, days)
      const { delta, percent } =
        result.yesterday !== null && result.previous !== null
          ? compareAmounts(result.yesterday, result.previous)
          : { delta: null, percent: null }
      return {
        connection: target,
        revision,
        governed: false as const,
        freshness: 'unknown' as const,
        definition:
          'External current subtotal of non-test, non-cancelled orders by processing date. All shops and channels readable by the warehouse role. Not net revenue.',
        statement: result.statement,
        observed_at: result.observed_at,
        timezone,
        currency,
        yesterday: { ...days.yesterday, day: yesterday, total: result.yesterday },
        previous: { ...days.previous, day: previous, total: result.previous },
        delta,
        percent,
      }
    },
    async disclosed({ tx, trace }, { request }, plan, answer) {
      await tx.query(
        `insert into warehouse_observation(trace,statement_id,observed_at,timezone,currency,yesterday,previous,plan_trace)
      values($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          trace,
          answer.statement,
          answer.observed_at,
          plan.timezone,
          plan.currency,
          plan.yesterday,
          plan.previous,
          request ?? null,
        ],
      )
    },
  })
}
