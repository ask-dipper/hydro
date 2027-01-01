/**
 * Publishes complete, unchanging versions of one dataset of synthetic orders in Snowflake. Internal:
 * the package does not export it, and it works only in a disposable test schema. The rules are in
 * docs/concepts/data/publication.md.
 */
import { createHash, randomUUID } from 'node:crypto'
import { type Bind, type Runner, WarehouseError } from './session.ts'

const MESSAGES = {
  invalid: 'The publication request is not valid',
  stale: 'Another publication replaced the version this build started from',
  older: 'The build read its source before the current version did',
  duplicate: 'An order would appear more than once',
  missing: 'An order from the replaced days is not in the build',
  conflict: 'The run already published something else',
}
export type RefusalCode = keyof typeof MESSAGES

/** Nothing was published. The message never holds an order. */
export class PublicationRefused extends Error {
  override name = 'PublicationRefused'
  readonly code: RefusalCode
  constructor(code: RefusalCode) {
    super(MESSAGES[code])
    this.code = code
  }
}

export interface Order {
  id: string
  /** The local day the order belongs to. */
  day: string
  /** An exact decimal, with at most 10 places. */
  subtotal: string
  channel: string
}
export interface Build {
  run: string
  /** The publication that was current when the build started. */
  replaces: string | null
  /** Whole local days, up to but not including `until`. */
  from: string
  until: string
  /** When the source read began, in UTC to the millisecond. It becomes the checkpoint. */
  observedAt: string
  orders: readonly Order[]
}
export interface Current {
  id: string | null
  /** How many publications there have been. */
  sequence: number
  /** How many times a publisher took the dataset's turn and committed. */
  turns: number
  checkpoint: string | null
  orders: number
  /** An exact decimal with 10 places, or null without orders. */
  total: string | null
}

const SCOPE = /^[A-Z_][A-Z0-9_]{0,254}\.DIPPER_TEST_[0-9A-F]{32}$/
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const AMOUNT = /^-?\d{1,20}(\.\d{1,10})?$/
const MAX_ORDERS = 1000
const MAX_DAYS = 14

/** The only tables a publication schema holds. */
export const TABLES = [
  'PUBLICATION_CONTROL',
  'PUBLICATION',
  'PUBLICATION_DAY',
  'PUBLICATION_ORDER',
] as const

const TIME = `'YYYY-MM-DD"T"HH24:MI:SS.FF3"Z"'`
const DAY = `'YYYY-MM-DD'`

/** All the SQL there is. `scope` is the only text added to it, and values are always bound. */
function statements(scope: string) {
  if (!SCOPE.test(scope)) throw new WarehouseError('invalid_request')
  const [control, publication, day, order] = TABLES.map((table) => `${scope}.${table}`)
  return {
    // Snowflake records primary keys but does not enforce them, so every rule is checked below.
    create: [
      `CREATE TRANSIENT TABLE ${publication} (id VARCHAR NOT NULL, sequence INTEGER NOT NULL,
  replaces VARCHAR, run VARCHAR NOT NULL, digest VARCHAR NOT NULL, from_day DATE NOT NULL,
  until_day DATE NOT NULL, observed_at TIMESTAMP_NTZ(3) NOT NULL, orders INTEGER NOT NULL,
  published_at TIMESTAMP_NTZ NOT NULL)`,
      `CREATE TRANSIENT TABLE ${day} (publication VARCHAR NOT NULL, day DATE NOT NULL,
  source VARCHAR NOT NULL, orders INTEGER NOT NULL)`,
      `CREATE TRANSIENT TABLE ${order} (publication VARCHAR NOT NULL, id VARCHAR NOT NULL,
  day DATE NOT NULL, subtotal NUMBER(30, 10) NOT NULL, channel VARCHAR NOT NULL)`,
      `CREATE TRANSIENT TABLE ${control} AS
SELECT 0::INTEGER AS turns, NULL::VARCHAR AS current_publication`,
    ],
    begin: 'BEGIN TRANSACTION',
    // Locks the table until the transaction ends, so a second publisher waits here. Each statement
    // sees what was committed before it began, so the checks must be later statements.
    turn: `UPDATE ${control} SET turns = turns + 1`,
    check: `WITH base AS (
  SELECT c.current_publication, p.observed_at, p.sequence
  FROM ${control} c LEFT JOIN ${publication} p ON p.id = c.current_publication
), kept_day AS (
  SELECT d.day FROM ${day} d JOIN base b ON d.publication = b.current_publication
  WHERE d.day < TO_DATE(?, ${DAY}) OR d.day >= TO_DATE(?, ${DAY})
), previous AS (
  SELECT o.id, o.day < TO_DATE(?, ${DAY}) OR o.day >= TO_DATE(?, ${DAY}) AS kept
  FROM ${order} o JOIN base b ON o.publication = b.current_publication
), loaded AS (
  SELECT f.value:id::VARCHAR AS id
  FROM (SELECT PARSE_JSON(?) AS body) j, LATERAL FLATTEN(INPUT => j.body) f
)
SELECT b.current_publication, TO_CHAR(b.observed_at, ${TIME}), COALESCE(b.sequence, 0),
  (SELECT COALESCE(MAX(sequence), 0) FROM ${publication}), r.id, r.digest,
  (SELECT COUNT(*) FROM kept_day),
  (SELECT COUNT(*) FROM previous WHERE kept),
  (SELECT COUNT(*) FROM previous WHERE kept AND id IN (SELECT id FROM loaded)),
  (SELECT COUNT(*) FROM previous WHERE NOT kept AND id NOT IN (SELECT id FROM loaded))
FROM base b LEFT JOIN ${publication} r ON r.run = ?`,
    publication: `INSERT INTO ${publication}
  (id, sequence, replaces, run, digest, from_day, until_day, observed_at, orders, published_at)
SELECT ?, ?, ?::VARCHAR, ?, ?, TO_DATE(?, ${DAY}), TO_DATE(?, ${DAY}),
  TO_TIMESTAMP_NTZ(?, ${TIME}), ?, SYSDATE()`,
    days: `INSERT INTO ${day} (publication, day, source, orders)
SELECT ?::VARCHAR, day, source, orders FROM ${day}
WHERE publication = ?::VARCHAR AND (day < TO_DATE(?, ${DAY}) OR day >= TO_DATE(?, ${DAY}))
UNION ALL
SELECT ?::VARCHAR, TO_DATE(f.value:day::VARCHAR, ${DAY}), ?::VARCHAR, f.value:orders::INTEGER
FROM (SELECT PARSE_JSON(?) AS body) j, LATERAL FLATTEN(INPUT => j.body) f`,
    orders: `INSERT INTO ${order} (publication, id, day, subtotal, channel)
SELECT ?::VARCHAR, id, day, subtotal, channel FROM ${order}
WHERE publication = ?::VARCHAR AND (day < TO_DATE(?, ${DAY}) OR day >= TO_DATE(?, ${DAY}))
UNION ALL
SELECT ?::VARCHAR, f.value:id::VARCHAR, TO_DATE(f.value:day::VARCHAR, ${DAY}),
  f.value:subtotal::VARCHAR::NUMBER(30, 10), f.value:channel::VARCHAR
FROM (SELECT PARSE_JSON(?) AS body) j, LATERAL FLATTEN(INPUT => j.body) f`,
    move: `UPDATE ${control} SET current_publication = ?
WHERE current_publication IS NOT DISTINCT FROM ?::VARCHAR`,
    commit: 'COMMIT',
    rollback: 'ROLLBACK',
    find: `SELECT id FROM ${publication} WHERE run = ?`,
    // One statement, so the pointer and the orders come from the same moment.
    current: `SELECT p.id, COALESCE(p.sequence, 0), c.turns, TO_CHAR(p.observed_at, ${TIME}),
  COUNT(o.id), TO_VARCHAR(SUM(o.subtotal))
FROM ${control} c LEFT JOIN ${publication} p ON p.id = c.current_publication
LEFT JOIN ${order} o ON o.publication = p.id
GROUP BY p.id, p.sequence, c.turns, p.observed_at`,
  }
}

/** Every day in the range, or undefined if it is not a real one. */
function daysOf(from: string, until: string) {
  try {
    const start = Temporal.PlainDate.from(from)
    const count = start.until(Temporal.PlainDate.from(until), { largestUnit: 'days' }).days
    if (start.toString() !== from || start.add({ days: count }).toString() !== until)
      return undefined
    if (count < 1 || count > MAX_DAYS) return undefined
    return Array.from({ length: count }, (_, index) => start.add({ days: index }).toString())
  } catch {
    return undefined
  }
}

const isInstant = (time: string) => {
  const parsed = Date.parse(time)
  return !Number.isNaN(parsed) && new Date(parsed).toISOString() === time
}

/** Everything that can be decided without Snowflake. */
function prepare({ run, replaces, from, until, observedAt, orders }: Build) {
  const counts = new Map(daysOf(from, until)?.map((day) => [day, 0]))
  if (
    counts.size === 0 ||
    !UUID.test(run) ||
    (replaces !== null && !UUID.test(replaces)) ||
    !isInstant(observedAt) ||
    orders.length > MAX_ORDERS
  )
    throw new PublicationRefused('invalid')
  for (const { id, day, subtotal, channel } of orders) {
    const count = counts.get(day)
    if (count === undefined || !id || !channel || !AMOUNT.test(subtotal))
      throw new PublicationRefused('invalid')
    counts.set(day, count + 1)
  }
  if (new Set(orders.map((order) => order.id)).size !== orders.length)
    throw new PublicationRefused('duplicate')
  const rows = orders
    .map(({ id, day, subtotal, channel }) => ({ id, day, subtotal, channel }))
    .toSorted((a, b) => (a.id < b.id ? -1 : 1))
  return {
    days: [...counts].map(([day, count]) => ({ day, orders: count })),
    orders: JSON.stringify(rows),
    // Tells a retry apart from a reused run.
    digest: createHash('sha256')
      .update(JSON.stringify([run, replaces, from, until, observedAt, rows]))
      .digest('hex'),
  }
}

/** Publications in one disposable schema, written as `DATABASE.SCHEMA`. */
export function publicationsIn(scope: string) {
  const sql = statements(scope)

  const one = async (runner: Runner, statement: string, binds: Bind[] = []) => {
    const { rows } = await runner.run({ sql: statement, binds, maxRows: 1 })
    return rows[0]
  }
  /** Snowflake answers a write with the number of rows it changed. */
  const change = async (runner: Runner, statement: string, rows: number, binds: Bind[] = []) => {
    const changed = await one(runner, statement, binds)
    if (changed?.[0] !== String(rows)) throw new WarehouseError('query_failed')
  }

  async function publish(session: Runner, build: Build): Promise<string> {
    const { run, replaces, from, until, observedAt } = build
    const { days, orders, digest } = prepare(build)
    // Never issue ROLLBACK after a lost answer. An unacknowledged INSERT
    // could still arrive after it and then run outside the transaction.
    let answered = false
    const runner: Runner = {
      close: session.close,
      async run(statement) {
        answered = false
        const result = await session.run(statement)
        answered = true
        return result
      },
    }
    try {
      await runner.run({ sql: sql.begin, maxRows: 1 })
      await change(runner, sql.turn, 1)
      const found = await one(runner, sql.check, [from, until, from, until, orders, run])
      if (found?.length !== 10) throw new WarehouseError('query_failed')
      const [current, checkpoint, sequence, latest, earlier, earlierDigest] = found
      const [keptDays, kept, repeated, missing] = found.slice(6).map(Number)
      if (keptDays === undefined || kept === undefined) throw new WarehouseError('query_failed')
      if (typeof earlier === 'string') {
        if (earlierDigest !== digest) throw new PublicationRefused('conflict')
        await runner.run({ sql: sql.rollback, maxRows: 1 })
        return earlier
      }
      // The pointer must be on the newest version, or an earlier change to it was lost.
      if (sequence !== latest) throw new WarehouseError('query_failed')
      if (current !== replaces) throw new PublicationRefused('stale')
      if (current !== null && (typeof checkpoint !== 'string' || observedAt < checkpoint))
        throw new PublicationRefused('older')
      if (repeated !== 0) throw new PublicationRefused('duplicate')
      if (missing !== 0) throw new PublicationRefused('missing')

      const id = randomUUID()
      const loaded = build.orders.length
      const about = [id, Number(sequence) + 1, replaces, run, digest, from, until, observedAt]
      const range = [id, replaces, from, until, id]
      await change(runner, sql.publication, 1, [...about, loaded])
      await change(runner, sql.days, keptDays + days.length, [...range, id, JSON.stringify(days)])
      await change(runner, sql.orders, kept + loaded, [...range, orders])
      await change(runner, sql.move, 1, [id, replaces])
      await runner.run({ sql: sql.commit, maxRows: 1 })
      return id
    } catch (error) {
      const refused =
        error instanceof WarehouseError &&
        error.code === 'query_failed' &&
        /^00\d{4}$/.test(error.snowflakeCode ?? '')
      if (answered || refused)
        await session.run({ sql: sql.rollback, maxRows: 1 }).catch(() => session.close())
      else await session.close()
      throw error
    }
  }

  return {
    async create(runner: Runner) {
      for (const statement of sql.create) await runner.run({ sql: statement, maxRows: 1 })
    },
    /**
     * Replaces whole days and returns the publication's ID, or refuses and changes nothing.
     * Repeating a build returns the first result. After any other error the commit may still have
     * happened, so call `find` from a new session before trying again.
     */
    publish,
    async find(runner: Runner, run: string): Promise<string | undefined> {
      const id = (await one(runner, sql.find, [run]))?.[0]
      return typeof id === 'string' ? id : undefined
    },
    /** What readers see: the current version only. */
    async current(runner: Runner): Promise<Current> {
      const row = await one(runner, sql.current)
      if (row?.length !== 6) throw new WarehouseError('query_failed')
      const [id, checkpoint, total] = [row[0], row[3], row[5]].map((cell) =>
        typeof cell === 'string' ? cell : null,
      )
      return {
        id: id ?? null,
        sequence: Number(row[1]),
        turns: Number(row[2]),
        checkpoint: checkpoint ?? null,
        orders: Number(row[4]),
        total: total ?? null,
      }
    },
  }
}
