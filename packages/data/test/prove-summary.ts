import { type Driver, loadDriver, type Statement } from '../src/driver.ts'
import { openRunner, type Runner, WarehouseError, type WarehouseOptions } from '../src/session.ts'
import { type Pair, summary, SummaryRefused, type SummaryRefusalCode } from '../src/summary.ts'
import { proofSchema, removeProof } from './disposable.ts'

/** Safe to print. It holds only constants and the schema's random name. */
export interface SummaryReport {
  passed: string[]
  /** The IDs in the answers are the ones the driver was given for the reads. */
  statementsMatched: true
  /** Snowflake confirmed the sign-out of every session, including those that ended in a refusal. */
  signedOut: true
  schema: string
  schemaRemoved: true
}

/** Safe to print, with its cause. Orders in it are synthetic. */
export class SummaryProofFailed extends Error {
  override name = 'SummaryProofFailed'
  /** The step that failed, or undefined if only the cleanup did. */
  readonly step: string | undefined
  readonly schema: string
  /** The schema is gone or was never created. If false, a person must look for it. */
  readonly schemaRemoved: boolean
  readonly signedOut: boolean

  constructor(
    outcome: Pick<SummaryProofFailed, 'step' | 'schema' | 'schemaRemoved' | 'signedOut'>,
    options: ErrorOptions,
  ) {
    const { step, schema, schemaRemoved, signedOut } = outcome
    super(
      [
        `The summary proof failed at: ${step ?? 'cleanup'}`,
        schemaRemoved
          ? `The test schema ${schema} does not exist`
          : `The test schema ${schema} may still exist and needs a person`,
        ...(signedOut ? [] : ['Snowflake did not confirm every sign-out']),
      ].join('. '),
      options,
    )
    this.step = step
    this.schema = schema
    this.schemaRemoved = schemaRemoved
    this.signedOut = signedOut
  }
}

interface Order {
  shop: string
  id: string
  /** Nanoseconds since 1970, as text. */
  processed: string
  cancelled: string | null
  currency: string
  test: boolean | null
  amount: string | null
}
interface Case {
  name: string
  table: string
  orders: Order[]
  expected: { previous: string | null; yesterday: string | null } | SummaryRefusalCode
  /** Stores amounts as FLOAT, or offers a view of another case's table. Neither is acceptable. */
  unsuitable?: 'float' | 'view'
}

const HOUR = 3_600_000
const READ = 'WITH matching_columns AS'

/** Two whole UTC days a week apart. The last ended at the latest midnight. */
function days() {
  const midnight = Math.floor(Date.now() / (24 * HOUR)) * 24 * HOUR
  const at = (hours: number) => midnight - hours * HOUR
  const day = (start: number, end: number) => ({
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
  })
  const window: Pair = {
    previous: day(at(192), at(168)),
    yesterday: day(at(24), at(0)),
    currency: 'USD',
  }
  return { window, cases: cases(at(192), at(168), at(24), at(0)) }
}

function cases(from: number, until: number, start: number, end: number): Case[] {
  /** `shift` is in nanoseconds, the finest time Snowflake stores. */
  const order = (
    id: string,
    time: number,
    amount: string | null,
    { shift = 0n, ...changes }: Partial<Order> & { shift?: bigint } = {},
  ): Order => ({
    shop: 'synthetic-a',
    id: `synthetic-${id}`,
    processed: String(BigInt(time) * 1_000_000n + shift),
    cancelled: null,
    currency: 'USD',
    test: false,
    amount,
    ...changes,
  })
  const outside = [
    order('early', from, '500', { shift: -1n }),
    order('between', until, '500'),
    order('before', start, '500', { shift: -1n }),
    order('late', end, '500'),
  ]
  const noon = start + 12 * HOUR
  return [
    {
      name: 'exact amounts at the edges',
      table: 'EDGES',
      orders: [
        ...outside,
        order('1', from, '0.0000000001'),
        order('2', until, '1234567890.0123456789', { shift: -1n }),
        order('3', start, '12345678901234567.1234567891'),
        order('4', end, '0.1', { shift: -1n }),
        order('4', noon, '0.0000000009', { shop: 'synthetic-b' }),
        order('5', noon, '900', { test: true, currency: 'EUR' }),
        order('6', noon, null, { cancelled: String(BigInt(noon) * 1_000_000n) }),
      ],
      expected: {
        previous: '1234567890.0123456790',
        yesterday: '12345678901234567.2234567900',
      },
    },
    {
      name: 'no orders',
      table: 'EMPTY_DAYS',
      orders: outside,
      expected: { previous: null, yesterday: null },
    },
    {
      name: 'a free order is not an empty day',
      table: 'FREE',
      orders: [order('1', noon, '0')],
      expected: { previous: null, yesterday: '0.0000000000' },
    },
    {
      name: 'duplicate across days',
      table: 'DUPLICATE',
      orders: [order('1', from, '1'), order('1', noon, '1')],
      expected: 'duplicate',
    },
    {
      name: 'mixed currency',
      table: 'CURRENCY',
      orders: [order('1', noon, '1'), order('2', noon, '1', { currency: 'EUR' })],
      expected: 'currency',
    },
    {
      name: 'unknown test flag',
      table: 'UNFLAGGED',
      orders: [order('1', noon, '1'), order('2', noon, '1', { test: null })],
      expected: 'incomplete',
    },
    {
      name: 'approximate amounts refused',
      table: 'APPROXIMATE',
      orders: [order('1', noon, '1')],
      expected: 'source',
      unsuitable: 'float',
    },
    { name: 'view refused', table: 'A_VIEW', orders: [], expected: 'source', unsuitable: 'view' },
  ]
}

const reasonOf = (result: PromiseSettledResult<unknown>): unknown =>
  result.status === 'rejected' ? result.reason : undefined

/**
 * Creates one case's table. Times are loaded as numbers, so they do not depend on how the read
 * parses its boundaries.
 */
async function create(runner: Runner, scope: string, { table, orders, unsuitable }: Case) {
  if (unsuitable === 'view') {
    const sql = `CREATE VIEW ${scope}."${table}" AS SELECT * FROM ${scope}."EDGES"`
    await runner.run({ sql, maxRows: 1 })
    return
  }
  const amount = unsuitable === 'float' ? 'FLOAT' : 'NUMBER(38, 10)'
  await runner.run({
    sql: `CREATE TRANSIENT TABLE ${scope}."${table}" (shop_id VARCHAR, order_id VARCHAR,
  processed_at TIMESTAMP_LTZ, cancelled_at TIMESTAMP_TZ, updated_at TIMESTAMP_TZ,
  currency_code VARCHAR, test BOOLEAN, current_subtotal_price_shop_amount ${amount})`,
    maxRows: 1,
  })
  const { rows } = await runner.run({
    sql: `INSERT INTO ${scope}."${table}"
SELECT f.value:shop::VARCHAR, f.value:id::VARCHAR,
  TO_TIMESTAMP_LTZ(f.value:processed::VARCHAR::NUMBER(38, 0), 9),
  TO_TIMESTAMP_LTZ(f.value:cancelled::VARCHAR::NUMBER(38, 0), 9)::TIMESTAMP_TZ,
  CURRENT_TIMESTAMP()::TIMESTAMP_TZ, f.value:currency::VARCHAR, f.value:test::BOOLEAN,
  f.value:amount::VARCHAR::NUMBER(38, 10)
FROM (SELECT PARSE_JSON(?) AS body) j, LATERAL FLATTEN(INPUT => j.body) f`,
    binds: [JSON.stringify(orders)],
    maxRows: 1,
  })
  if (rows[0]?.[0] !== String(orders.length))
    throw new Error('Not every synthetic order was stored')
}

/** The driver's own ID for a statement. The platform does not use it, so its type omits it. */
const idOf = (statement: Statement): unknown =>
  'getQueryId' in statement && typeof statement.getQueryId === 'function'
    ? Reflect.apply(statement.getQueryId, statement, [])
    : undefined

/** Watches every session without changing what it sends. */
function watch(load: () => Promise<Driver>) {
  let opened = 0
  let confirmed = 0
  let read: unknown
  return {
    /** The driver's ID for the latest read. */
    read: () => read,
    signedOut: () => opened === confirmed,
    async load(): Promise<Driver> {
      const driver = await load()
      return {
        createConnection(settings) {
          const open = driver.createConnection(settings)
          opened++
          let ended = false
          return {
            connect: (callback) => open.connect(callback),
            destroy: (callback) =>
              open.destroy((error) => {
                if (!error && !ended) confirmed++
                ended ||= !error
                callback(error)
              }),
            execute: (request) =>
              open.execute({
                ...request,
                complete(error, done) {
                  if (!error && request.sqlText.startsWith(READ)) read = idOf(done)
                  request.complete(error, done)
                },
              }),
          }
        },
      }
    },
  }
}

/**
 * Proves the two-day summary on Snowflake with synthetic orders, in a new schema that it removes.
 * The summary's own SQL runs unchanged. It calls Snowflake, so an operator runs it and no test may.
 * The role needs CREATE SCHEMA on the test database. `deadlineMs` applies to each session. The proof
 * opens ten, one at a time: one to set up, one for each of the eight cases and one to clean up.
 */
export const verifySummary = (
  options: WarehouseOptions,
  database: string,
): Promise<SummaryReport> => proveSummary(options, database, loadDriver)

/** `verifySummary` with a driver that tests can replace. */
export async function proveSummary(
  options: WarehouseOptions,
  database: string,
  load: () => Promise<Driver>,
): Promise<SummaryReport> {
  if (database.length > 128) throw new WarehouseError('invalid_request')
  const schema = proofSchema(options, database)
  const scope = `"${schema.database}"."${schema.name}"`
  const { window, cases: all } = days()
  const watched = watch(load)
  const passed: string[] = []
  let step = 'setup'
  /** Nothing was sent, or Snowflake itself refused. An unanswered request may still succeed later. */
  let neverCreated = true

  const prove = async () => {
    const runner = await openRunner(options, watched.load, database)
    try {
      neverCreated = false
      const sql = `CREATE TRANSIENT SCHEMA ${scope} COMMENT = '${schema.marker}'`
      const [created] = await Promise.allSettled([runner.run({ sql, maxRows: 1 })])
      if (created.status === 'rejected') {
        const reason = reasonOf(created)
        neverCreated =
          reason instanceof WarehouseError &&
          reason.code === 'query_failed' &&
          /^00\d{4}$/.test(reason.snowflakeCode ?? '')
        throw reason
      }
      for (const item of all) await create(runner, scope, item)
    } finally {
      await runner.close()
    }
    for (const item of all) {
      step = item.name
      const source = { database: schema.database, schema: schema.name, table: item.table }
      const [result] = await Promise.allSettled([summary(options, source, window, watched.load)])
      const reason = reasonOf(result)
      const seen =
        result.status === 'fulfilled'
          ? { previous: result.value.previous, yesterday: result.value.yesterday }
          : reason instanceof SummaryRefused
            ? reason.code
            : undefined
      if (JSON.stringify(seen) !== JSON.stringify(item.expected))
        throw reason instanceof Error ? reason : wrong(seen)
      if (result.status === 'fulfilled' && result.value.statement !== watched.read())
        throw new Error('The summary named another statement')
      passed.push(item.name)
    }
  }
  const [outcome] = await Promise.allSettled([prove()])
  const tables = all.filter((item) => item.unsuitable !== 'view').map((item) => item.table)
  const views = all.filter((item) => item.unsuitable === 'view').map((item) => item.table)
  const [cleanup] = await Promise.allSettled([
    neverCreated
      ? Promise.resolve(true)
      : removeProof(options, schema, { tables, views, quoted: true }, watched.load).then(
          (r) => r.removed,
        ),
  ])
  const schemaRemoved = cleanup.status === 'fulfilled' && cleanup.value
  const signedOut = watched.signedOut()
  if (outcome.status === 'rejected' || !schemaRemoved || !signedOut)
    throw new SummaryProofFailed(
      {
        step: outcome.status === 'rejected' ? step : undefined,
        schema: schema.name,
        schemaRemoved,
        signedOut,
      },
      { cause: reasonOf(outcome) ?? reasonOf(cleanup) },
    )
  return { passed, statementsMatched: true, signedOut, schema: schema.name, schemaRemoved }
}

const wrong = (seen: unknown) => new Error(`The summary answered ${JSON.stringify(seen)}`)
