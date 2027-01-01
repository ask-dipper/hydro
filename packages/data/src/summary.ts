/**
 * Totals two reporting days of an orders table the platform did not publish. Internal: the host
 * chooses the table, and callers supply no SQL, names or credentials.
 *
 * It answers completely or not at all. It does not say how fresh the source is.
 */
import type { Driver } from './driver.ts'
import { type Cell, openSession, WarehouseError, type WarehouseOptions } from './session.ts'

const MESSAGES = {
  source: 'The source is not a table with the expected columns',
  incomplete: 'An order is missing a value the summary needs',
  duplicate: 'An order appears more than once',
  currency: 'An order is in another currency',
  unconfirmed: 'Snowflake did not confirm the sign-out',
}
export type SummaryRefusalCode = keyof typeof MESSAGES

/** There is no answer. The message never holds the request or an order. */
export class SummaryRefused extends Error {
  override name = 'SummaryRefused'
  readonly code: SummaryRefusalCode
  constructor(code: SummaryRefusalCode) {
    super(MESSAGES[code])
    this.code = code
  }
}

/** A table the host approved. Names are in upper case, as Snowflake stores them. */
export interface Table {
  database: string
  schema: string
  table: string
}
/** One reporting day in UTC to the millisecond, up to but not including `end`. */
export interface Day {
  start: string
  end: string
}
/** The same weekday in consecutive weeks. */
export interface Pair {
  previous: Day
  yesterday: Day
  /** The currency every order must be in, such as `USD`. */
  currency: string
}
export interface Summary {
  /** An exact decimal with 10 places, or null without orders. */
  previous: string | null
  yesterday: string | null
  /** Snowflake's ID for the query that read the orders. */
  statement: string
  /** When that query began, by Snowflake's clock. It saw what was committed before then. */
  observed_at: string
}

const HOUR = 3_600_000
const WEEK = 7 * 24 * HOUR
const PLACES = 10

const NAME = /^[A-Z_][A-Z0-9_]{0,127}$/
const CURRENCY = /^[A-Z]{3}$/
const QUERY_ID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/
const COUNT = /^\d{1,38}$/
/** A sum of a NUMBER with at most 10 places, as Snowflake writes it. */
const AMOUNT = /^(-?)(\d{1,38})(?:\.(\d{1,10}))?$/

/** Reads the offset, so the session's time zone cannot move a boundary. */
const BOUNDARY = `TO_TIMESTAMP_TZ(?, 'YYYY-MM-DD"T"HH24:MI:SS.FF3TZH:TZM')`
const BLANK = `' \\t\\r\\n'`

/**
 * The only read. It returns one row whatever the table holds, and checks the table in the same
 * statement as the sums. COUNT_IF skips null, so no condition in it may be null, and Snowflake
 * documents that it answers null instead of 0 when nothing matches.
 */
const read = ({ database, schema, table }: Table) => `WITH matching_columns AS (
  SELECT COUNT(*) AS found FROM "${database}".INFORMATION_SCHEMA.COLUMNS c
  WHERE c.table_schema = ? AND c.table_name = ? AND (
    (c.column_name IN ('SHOP_ID', 'ORDER_ID', 'CURRENCY_CODE') AND c.data_type IN ('TEXT', 'VARCHAR'))
    OR (c.column_name IN ('PROCESSED_AT', 'CANCELLED_AT', 'UPDATED_AT')
      AND c.data_type IN ('TIMESTAMP_LTZ', 'TIMESTAMP_TZ'))
    OR (c.column_name = 'TEST' AND c.data_type = 'BOOLEAN')
    OR (c.column_name = 'CURRENT_SUBTOTAL_PRICE_SHOP_AMOUNT' AND c.data_type = 'NUMBER'
      AND c.numeric_scale BETWEEN 0 AND ${PLACES}))
), matching_tables AS (
  SELECT COUNT(*) AS found FROM "${database}".INFORMATION_SCHEMA.TABLES t
  WHERE t.table_schema = ? AND t.table_name = ? AND t.table_type = 'BASE TABLE'
), scoped AS (
  SELECT o.shop_id AS shop, o.order_id AS id, o.processed_at AS processed,
    o.test AS is_test, o.currency_code AS currency,
    o.current_subtotal_price_shop_amount AS amount,
    COALESCE(NOT o.test, FALSE) AND o.cancelled_at IS NULL AS counts,
    COALESCE(o.processed_at < ${BOUNDARY}, FALSE) AS is_previous
  FROM "${database}"."${schema}"."${table}" o
  WHERE (o.processed_at >= ${BOUNDARY} AND o.processed_at < ${BOUNDARY})
    OR (o.processed_at >= ${BOUNDARY} AND o.processed_at < ${BOUNDARY})
    OR o.processed_at IS NULL
), totals AS (
  SELECT
    COALESCE(COUNT_IF(processed IS NULL OR is_test IS NULL
      OR COALESCE(TRIM(shop, ${BLANK}), '') = '' OR COALESCE(TRIM(id, ${BLANK}), '') = ''
      OR (counts AND (amount IS NULL OR COALESCE(TRIM(currency, ${BLANK}), '') = ''))), 0) AS incomplete,
    COUNT(*) - COUNT(DISTINCT shop, id) AS repeated,
    COALESCE(COUNT_IF(counts AND currency IS DISTINCT FROM ?), 0) AS foreign_orders,
    SUM(CASE WHEN counts AND is_previous THEN amount END) AS previous_total,
    SUM(CASE WHEN counts AND NOT is_previous THEN amount END) AS yesterday_total
  FROM scoped
)
SELECT mc.found, mt.found, s.incomplete, s.repeated, s.foreign_orders,
  TO_VARCHAR(s.previous_total), TO_VARCHAR(s.yesterday_total),
  TO_CHAR(CONVERT_TIMEZONE('UTC', CURRENT_TIMESTAMP()), 'YYYY-MM-DD"T"HH24:MI:SS.FF3"Z"')
FROM totals s CROSS JOIN matching_columns mc CROSS JOIN matching_tables mt`

/** The session runs one statement at a time, so the last one is the read. */
const IDENTIFY = 'SELECT LAST_QUERY_ID()'

/** Milliseconds, or NaN if the text is not in exactly the form `toISOString` writes. */
function instant(text: string) {
  const time = Date.parse(text)
  return !Number.isNaN(time) && new Date(time).toISOString() === text ? time : Number.NaN
}

/** Everything that can be decided without Snowflake. NaN fails every comparison. */
function prepare(table: Table, { previous, yesterday, currency }: Pair) {
  const [from, until] = [instant(previous.start), instant(previous.end)]
  const [start, end] = [instant(yesterday.start), instant(yesterday.end)]
  const now = Date.now()
  // A clock change makes a day an hour shorter or longer, and moves it by up to an hour.
  const isDay = (length: number) => length >= 23 * HOUR && length <= 25 * HOUR
  const isWeek = (gap: number) => Math.abs(gap - WEEK) <= HOUR
  if (
    ![table.database, table.schema, table.table].every((name) => NAME.test(name)) ||
    !CURRENCY.test(currency) ||
    !isDay(until - from) ||
    !isDay(end - start) ||
    !isWeek(start - from) ||
    !isWeek(end - until) ||
    !(end <= now) ||
    !(from >= now - 2 * WEEK)
  )
    throw new WarehouseError('invalid_request')
  const offset = (time: string) => time.replace('Z', '+00:00')
  const names = [table.schema, table.table]
  const range = [previous.start, previous.end, yesterday.start, yesterday.end].map(offset)
  return {
    sql: read(table),
    binds: [...names, ...names, offset(previous.end), ...range, currency],
    endsAt: end,
  }
}

/** Writes a sum with 10 places, or fails if it is not a plain decimal. */
function decimal(cell: Cell | undefined) {
  if (cell === null) return null
  const [, sign, whole, fraction = ''] = (typeof cell === 'string' && AMOUNT.exec(cell)) || []
  if (whole === undefined) throw new WarehouseError('query_failed')
  const amount = `${BigInt(whole)}.${fraction.padEnd(PLACES, '0')}`
  return sign && /[1-9]/.test(amount) ? `-${amount}` : amount
}

function interpret(row: Cell[] | undefined, endsAt: number) {
  if (row?.length !== 8) throw new WarehouseError('query_failed')
  const [columns, tables, incomplete, repeated, foreign] = row.slice(0, 5).map((cell) => {
    if (typeof cell !== 'string' || !COUNT.test(cell)) throw new WarehouseError('query_failed')
    return BigInt(cell)
  })
  if (columns !== 8n || tables !== 1n) throw new SummaryRefused('source')
  if (incomplete !== 0n) throw new SummaryRefused('incomplete')
  if (repeated !== 0n) throw new SummaryRefused('duplicate')
  if (foreign !== 0n) throw new SummaryRefused('currency')
  const observedAt = row[7]
  // A day that was still open by Snowflake's clock is not a complete one.
  if (typeof observedAt !== 'string' || !(instant(observedAt) >= endsAt))
    throw new WarehouseError('query_failed')
  return { previous: decimal(row[5]), yesterday: decimal(row[6]), observed_at: observedAt }
}

/** Signs in, totals both days in one statement and signs out. */
export async function summary(
  options: WarehouseOptions,
  table: Table,
  window: Pair,
  load: () => Promise<Driver>,
): Promise<Summary> {
  const { sql, binds, endsAt } = prepare(table, window)
  const { signal } = options
  const session = await openSession(options, load)
  let result: Summary
  let signedOut: boolean
  try {
    const { rows } = await session.query({ sql, binds, maxRows: 1 })
    const answer = interpret(rows[0], endsAt)
    const statement = (await session.query({ sql: IDENTIFY, maxRows: 1 })).rows[0]?.[0]
    if (typeof statement !== 'string' || !QUERY_ID.test(statement))
      throw new WarehouseError('query_failed')
    result = { ...answer, statement }
  } finally {
    signedOut = await session.close()
  }
  if (!signedOut) throw new SummaryRefused('unconfirmed')
  // The session stops listening once it starts to close.
  if (signal?.aborted) throw new WarehouseError('cancelled')
  return result
}
