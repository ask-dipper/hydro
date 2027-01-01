import { reportingWindow } from '@dipper/calendar'
import { createHash } from 'node:crypto'
import { matches, name, object, Type, uuid, type Static } from '@dipper/kernel'
import { PublicationError } from './error.ts'

const maxOrders = 1000
/** Allows for small differences between this clock and the one that timed the read. */
const clockSkew = 60_000

const day = Type.String({ pattern: '^[1-9]\\d{3}-\\d\\d-\\d\\d$' })
const time = Type.String({
  pattern: '^[1-9]\\d{3}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d(\\.\\d{1,9})?Z$',
})
const currency = Type.String({ pattern: '^[A-Z]{3}$' })

const target = {
  dataset: name,
  account: name,
  /** Hash of the serving contract. Rows are never carried from one producer to another. */
  producer: Type.String({ pattern: '^[a-f0-9]{64}$' }),
  /** Local days in `timezone`, up to but not including `until`. */
  from: day,
  until: day,
  timezone: Type.String({ pattern: '^[A-Za-z][A-Za-z0-9_+/-]{0,63}$' }),
  currency,
}
// Open, so that a stale plan can be planned again as it is. `checkRequest` keeps only these fields.
const requestSchema = Type.Object(target)
export type PlanRequest = Static<typeof requestSchema>
export const planSchema = object({ ...target, replaces: Type.Union([uuid, Type.Null()]) })
export type Plan = Static<typeof planSchema>

const order = object({
  id: Type.String({ pattern: '^gid://shopify/Order/[1-9]\\d{0,19}$' }),
  processedAt: time,
  updatedAt: time,
  cancelledAt: Type.Union([time, Type.Null()]),
  test: Type.Boolean(),
  channel: name,
  currentSubtotal: object({
    amount: Type.String({ pattern: '^-?\\d{1,20}(\\.\\d{1,10})?$' }),
    currency,
  }),
})
export type Order = Static<typeof order>
const loadSchema = object({
  run: uuid,
  /** The Git commit that produced the build. */
  revision: Type.String({ pattern: '^([a-f0-9]{40}|[a-f0-9]{64})$' }),
  /** When the source read began. */
  observedAt: time,
  rows: Type.Array(order),
})
export type Load = Static<typeof loadSchema>

export type Candidate = {
  plan: Plan
  run: string
  revision: string
  observedAt: string
  days: { day: string; orders: number }[]
  orders: (Omit<Order, 'currentSubtotal'> & { day: string; subtotal: string; currency: string })[]
  /** Identifies the whole request, so that a retry can be told apart from a reused run. */
  digest: string
}

/** Milliseconds, rounded down, so that a stored time reads back exactly as it was returned. */
function instant(value: string): string {
  try {
    return new Date(Temporal.Instant.from(value).epochMilliseconds).toISOString()
  } catch {
    throw new PublicationError('input')
  }
}

function daysOf({ from, until, timezone }: PlanRequest): string[] {
  try {
    return reportingWindow(from, until, timezone).days
  } catch {
    // An impossible date or an unknown timezone.
  }
  throw new PublicationError('interval')
}

export function checkRequest(value: unknown): PlanRequest {
  if (!matches(requestSchema, value)) throw new PublicationError('input')
  daysOf(value)
  const { dataset, account, producer, from, until, timezone, currency: money } = value
  return { dataset, account, producer, from, until, timezone, currency: money }
}

/** Everything that can be decided without the database. The result shares nothing with the input. */
export function checkCandidate(plan: unknown, load: unknown): Candidate {
  // Counted first, so that an oversized candidate is not inspected order by order.
  if (typeof load === 'object' && load !== null && 'rows' in load)
    if (Array.isArray(load.rows) && load.rows.length > maxOrders)
      throw new PublicationError('limit')
  if (!matches(planSchema, plan) || !matches(loadSchema, load)) throw new PublicationError('input')

  const counts = new Map(daysOf(plan).map((each) => [each, 0]))
  const observedAt = instant(load.observedAt)
  if (Date.parse(observedAt) > Date.now() + clockSkew) throw new PublicationError('clock')
  // Never call a partly elapsed day complete.
  const end = Temporal.PlainDate.from(plan.until).toZonedDateTime(plan.timezone)
  if (end.epochMilliseconds > Date.parse(observedAt)) throw new PublicationError('interval')

  const seen = new Set<string>()
  const orders = load.rows.map((row) => {
    if (!row.test) throw new PublicationError('not_test')
    if (row.currentSubtotal.currency !== plan.currency) throw new PublicationError('currency')
    if (seen.has(row.id)) throw new PublicationError('duplicate')
    seen.add(row.id)
    const processedAt = instant(row.processedAt)
    const local = Temporal.Instant.from(processedAt)
      .toZonedDateTimeISO(plan.timezone)
      .toPlainDate()
      .toString()
    const count = counts.get(local)
    if (count === undefined) throw new PublicationError('outside')
    counts.set(local, count + 1)
    return {
      id: row.id,
      day: local,
      processedAt,
      updatedAt: instant(row.updatedAt),
      cancelledAt: row.cancelledAt === null ? null : instant(row.cancelledAt),
      test: row.test,
      channel: row.channel,
      subtotal: row.currentSubtotal.amount,
      currency: row.currentSubtotal.currency,
    }
  })
  orders.sort((a, b) => (a.id < b.id ? -1 : 1))

  const { run, revision } = load
  const { dataset, account, producer, from, until, timezone, currency: money, replaces } = plan
  const identity = [dataset, account, producer, from, until, timezone, money, replaces]
  return {
    plan: { ...plan },
    run,
    revision,
    observedAt,
    days: [...counts].map(([each, count]) => ({ day: each, orders: count })),
    orders,
    digest: createHash('sha256')
      .update(JSON.stringify([identity, run, revision, observedAt, orders]))
      .digest('hex'),
  }
}
