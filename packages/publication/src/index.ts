// A disposable local stand-in for a warehouse, used to test the publication contract with synthetic
// orders. It is not a supported warehouse. The caller owns the transaction, and must recheck the
// active producer and the role before calling `publish` in it.
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import {
  matches,
  name,
  object,
  rows,
  transaction,
  Type,
  uuid,
  type Pool,
  type Tx,
} from '@dipper/kernel'
import {
  checkCandidate,
  checkRequest,
  type Load,
  type Plan,
  type PlanRequest,
} from './candidate.ts'
import { PublicationError } from './error.ts'

export { planSchema } from './candidate.ts'
export { PublicationError, type PublicationCode } from './error.ts'
export type { Load, Order, Plan, PlanRequest } from './candidate.ts'

/** `from`, `until`, `observedAt` and `rows` describe the replaced days, not the whole snapshot. */
export type Publication = Plan & {
  id: string
  run: string
  revision: string
  observedAt: string
  rows: number
}

export async function migratePublications(pool: Pool) {
  const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8')
  await transaction(pool, async (tx) => {
    await tx.query(sql)
  })
}

const stored = object({
  id: uuid,
  dataset: name,
  account: name,
  producer: Type.String(),
  from: Type.String(),
  until: Type.String(),
  timezone: Type.String(),
  currency: Type.String(),
  replaces: Type.Union([uuid, Type.Null()]),
  run: uuid,
  revision: Type.String(),
  observedAt: Type.String(),
  rows: Type.Integer(),
  sequence: Type.Integer(),
  digest: Type.String(),
})
const select = `select id, dataset, account, producer, to_char(from_day, 'YYYY-MM-DD') as "from",
  to_char(until_day, 'YYYY-MM-DD') as "until", timezone, currency, replaces, run, revision,
  to_char(observed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "observedAt",
  orders as "rows", sequence, digest from publication`

async function read(tx: Tx, where: 'dataset' | 'run', value: string) {
  const [row] = await rows(
    tx,
    stored,
    `${select} where ${where} = $1 order by sequence desc limit 1`,
    [value],
  )
  if (row === undefined) return undefined
  const { sequence, digest, ...publication } = row
  return { sequence, digest, publication }
}

/** A database error can quote an order, so it is dropped rather than attached. */
async function safely<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof PublicationError) throw error
    // The same run can only race itself past the lookup under two different datasets.
    const taken =
      error instanceof Error && 'constraint' in error && error.constraint === 'publication_run'
    throw new PublicationError(taken ? 'conflict' : 'unavailable')
  }
}

/** Call before reading the source, and keep the result with the build. */
export async function plan(tx: Tx, request: PlanRequest): Promise<Plan> {
  const target = checkRequest(request)
  return safely(async () => {
    const latest = await read(tx, 'dataset', target.dataset)
    return { ...target, replaces: latest?.publication.id ?? null }
  })
}

/** The newest version, or nothing if another producer published it. */
export async function current(
  tx: Tx,
  dataset: string,
  producer: string,
): Promise<Publication | undefined> {
  return safely(async () => {
    const latest = await read(tx, 'dataset', dataset)
    return latest?.publication.producer === producer ? latest.publication : undefined
  })
}

export async function find(tx: Tx, run: string): Promise<Publication | undefined> {
  if (!matches(uuid, run)) throw new PublicationError('input')
  return safely(async () => (await read(tx, 'run', run))?.publication)
}

/**
 * Replaces whole days, or refuses without writing anything. The dataset stays locked until the
 * caller's transaction ends. Repeating an identical request returns the first result.
 */
export async function publish(tx: Tx, planned: Plan, load: Load): Promise<Publication> {
  const candidate = checkCandidate(planned, load)
  const { plan: target, run, revision, observedAt, days, orders, digest } = candidate
  return safely(async () => {
    await tx.query(
      "select pg_advisory_xact_lock(hashtextextended('dipper.publication.' || $1, 0))",
      [target.dataset],
    )
    const earlier = await read(tx, 'run', run)
    if (earlier !== undefined) {
      if (earlier.digest !== digest) throw new PublicationError('conflict')
      return earlier.publication
    }

    const latest = await read(tx, 'dataset', target.dataset)
    const previous = latest?.publication
    if ((previous?.id ?? null) !== target.replaces) throw new PublicationError('stale')
    // Every publication read its source after the one it replaces, whichever days it covers.
    if (previous !== undefined && observedAt < previous.observedAt)
      throw new PublicationError('clock')
    // Another producer or account starts an empty snapshot. Its rows never mix with older ones.
    const continues = previous?.producer === target.producer && previous.account === target.account
    const kept = continues ? previous.id : null
    if (continues) {
      if (previous.timezone !== target.timezone || previous.currency !== target.currency)
        throw new PublicationError('contract')
      await refuseMoves(
        tx,
        previous.id,
        target,
        orders.map(({ id, updatedAt }) => ({ id, updatedAt })),
      )
    }

    const id = randomUUID()
    await tx.query(
      `insert into publication (id, dataset, sequence, replaces, account, producer, from_day,
         until_day, timezone, currency, run, revision, observed_at, orders, digest)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [
        ...[id, target.dataset, (latest?.sequence ?? 0) + 1, target.replaces, target.account],
        ...[target.producer, target.from, target.until, target.timezone, target.currency],
        ...[run, revision, observedAt, orders.length, digest],
      ],
    )
    await tx.query(
      `insert into publication_day (publication, day, source, observed_at, orders)
       select $1::uuid, day, source, observed_at, orders from publication_day
       where publication = $2::uuid and (day < $3 or day >= $4)
       union all
       select $1::uuid, day, $1::uuid, $5::timestamptz, orders from jsonb_to_recordset($6) as loaded(day date, orders integer)`,
      [id, kept, target.from, target.until, observedAt, JSON.stringify(days)],
    )
    await tx.query(
      `insert into publication_order (publication, id, day, processed_at, updated_at, cancelled_at,
         channel,test, subtotal, currency)
       select $1::uuid, id, day, processed_at, updated_at, cancelled_at, channel,test, subtotal, currency
       from publication_order where publication = $2::uuid and (day < $3 or day >= $4)
       union all
       select $1::uuid, id, day, "processedAt", "updatedAt", "cancelledAt", channel,test, subtotal, currency
       from jsonb_to_recordset($5) as loaded(id text, day date, "processedAt" timestamptz,
         "updatedAt" timestamptz, "cancelledAt" timestamptz, channel text, test boolean, subtotal numeric,
         currency text)`,
      [id, kept, target.from, target.until, JSON.stringify(orders)],
    )
    return { ...target, id, run, revision, observedAt, rows: orders.length }
  })
}

/**
 * An order that left the requested days may have been deleted or may now be on another day. The
 * candidate cannot tell which, so both are refused until every affected day is loaded together.
 */
const movement = object({ moved: Type.Boolean(), missing: Type.Boolean(), older: Type.Boolean() })
async function refuseMoves(
  tx: Tx,
  previous: string,
  { from, until }: Plan,
  orders: { id: string; updatedAt: string }[],
) {
  const [found] = await rows(
    tx,
    movement,
    `select
       coalesce(bool_or((day < $2 or day >= $3) and next.id is not null), false) as moved,
       coalesce(bool_or(day >= $2 and day < $3 and next.id is null), false) as missing,
       coalesce(bool_or(next."updatedAt"<prior.updated_at),false) as older
     from publication_order prior left join jsonb_to_recordset($4) next(id text,"updatedAt" timestamptz)
       on prior.id=next.id where publication = $1`,
    [previous, from, until, JSON.stringify(orders)],
  )
  if (found?.moved === true) throw new PublicationError('moved')
  if (found?.missing !== false) throw new PublicationError('missing')
  if (found.older) throw new PublicationError('stale')
}
