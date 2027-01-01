import { randomUUID } from 'node:crypto'
import { type Driver, loadDriver } from '../src/driver.ts'
import { openRunner, type Runner, WarehouseError, type WarehouseOptions } from '../src/session.ts'

/** Safe to print. It holds only constants and synthetic results. */
export interface StageReport {
  /** The live session had the requested role and no secondary ones. */
  roleVerified: true
  date: string
  timezone: string
  /** The local day in UTC. `end` is not part of it. */
  range: { start: string; end: string }
  rows: number
  /** An exact decimal. */
  total: string
}

/** The day clocks go forward in Denver, so it has 23 hours. */
const EXPECTED: StageReport = {
  roleVerified: true,
  date: '2026-03-08',
  timezone: 'America/Denver',
  range: { start: '2026-03-08T07:00:00Z', end: '2026-03-09T06:00:00Z' },
  rows: 2,
  total: '120.00',
}
/** Two orders at the edges of the day, and one just outside each edge. */
const ORDERS = `('2026-03-08T06:59:59.999999', 1.00),
  ('2026-03-08T07:00:00.000000', 100.00),
  ('2026-03-09T05:59:59.999999', 20.00),
  ('2026-03-09T06:00:00.000000', 7.00)`
const STAGED = 4

const BARE = /^[a-z_]\w{0,254}$/i
const TEST_ONLY = /(?:^|_)(?:DEV|DEVELOPMENT|TEST|SANDBOX)(?:_|$)/i
const FORBIDDEN = /PROD|ADMIN/i
export const isTestName = (name: string) =>
  BARE.test(name) && TEST_ONLY.test(name) && !FORBIDDEN.test(name)

/**
 * Proves that a test login can stage synthetic orders in a table only its own session sees, and
 * total one local day of them. It calls Snowflake, so an operator runs it and no test may.
 */
export const verifyStage = (options: WarehouseOptions, database: string): Promise<StageReport> =>
  stageOrders(options, database, loadDriver)

/** `verifyStage` with a driver that tests can replace. */
export async function stageOrders(
  options: WarehouseOptions,
  database: string,
  load: () => Promise<Driver>,
): Promise<StageReport> {
  if (![database, options.user, options.role, options.compute].every(isTestName))
    throw new WarehouseError('invalid_request')
  const runner = await openRunner(options, load, database)
  const [outcome] = await Promise.allSettled([stage(runner, database)])
  // Signing out is also what removes the table, so an unconfirmed one fails the proof.
  if (!(await runner.close()))
    throw new Error(
      'Snowflake did not confirm the sign-out, so the temporary table may still exist',
      outcome.status === 'rejected' ? { cause: outcome.reason } : {},
    )
  if (outcome.status === 'rejected') throw outcome.reason
  return outcome.value
}

async function stage({ run }: Runner, database: string): Promise<StageReport> {
  const table = `${database}.PUBLIC.DIPPER_TEST_${randomUUID().replaceAll('-', '')}`.toUpperCase()
  await run({
    sql: `CREATE TEMPORARY TABLE ${table} AS
SELECT TO_TIMESTAMP_NTZ(column1, 'YYYY-MM-DD"T"HH24:MI:SS.FF6') AS ordered_at,
  column2::NUMBER(12, 2) AS amount
FROM VALUES
  ${ORDERS}`,
    maxRows: 1,
  })
  // Snowflake works out the day itself. Neither the session's timezone nor its formats matter.
  const { rows } = await run({
    sql: `WITH bounds AS (
  SELECT CONVERT_TIMEZONE(?, 'UTC', TO_TIMESTAMP_NTZ(?, 'YYYY-MM-DD')) AS starts_at,
    CONVERT_TIMEZONE(?, 'UTC', DATEADD(day, 1, TO_TIMESTAMP_NTZ(?, 'YYYY-MM-DD'))) AS ends_at
), marked AS (
  SELECT starts_at, ends_at, amount, ordered_at >= starts_at AND ordered_at < ends_at AS in_day
  FROM ${table} CROSS JOIN bounds
)
SELECT TO_CHAR(starts_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), TO_CHAR(ends_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  COUNT(*), COUNT_IF(in_day), SUM(IFF(in_day, amount, 0))
FROM marked GROUP BY starts_at, ends_at`,
    binds: [EXPECTED.timezone, EXPECTED.date, EXPECTED.timezone, EXPECTED.date],
    maxRows: 1,
  })
  const { range, rows: count, total } = EXPECTED
  const expected = [[range.start, range.end, String(STAGED), String(count), total]]
  if (JSON.stringify(rows) !== JSON.stringify(expected))
    throw new Error('The staged orders do not add up to the expected day')
  return structuredClone(EXPECTED)
}
