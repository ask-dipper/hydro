import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { WarehouseOptions } from '../src/session.ts'
import { type Pair, summary, SummaryRefused, type Table } from '../src/summary.ts'
import { type Answer, failure, fails, fake, options, secret } from './fake.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const table: Table = { database: 'SHOPS', schema: 'RAW', table: 'ORDER' }
const statement = '01b2c3d4-0000-1a2b-0000-00012345abcd'

/** Hours before the start of the current UTC day. */
const today = Math.floor(Date.now() / DAY) * DAY
const before = (hours: number) => new Date(today - hours * HOUR).toISOString()
const pair = (from = 192, until = 168, start = 24, end = 0): Pair => ({
  previous: { start: before(from), end: before(until) },
  yesterday: { start: before(start), end: before(end) },
  currency: 'USD',
})

const observed = new Date().toISOString()
const good: unknown[] = ['8', '1', '0', '0', '0', '1234.5', '0.0000000001', observed]
const types = [...Array.from({ length: 5 }, () => 'fixed'), 'text', 'text', 'text']
const totals = (row: unknown[] = good): Answer => ({
  columns: types.map((type) => ['C', type]),
  rows: [row],
})
const identity = (id: unknown = statement): Answer => ({ columns: [['ID', 'text']], rows: [[id]] })
const isIdentify = (sql: string) => sql === 'SELECT LAST_QUERY_ID()'
/** Answers the read, then the request for its ID. */
const source = (read: Answer = totals(), id: Answer = identity(), confirm = true) =>
  fake({ answer: (sql) => (isIdentify(sql) ? id : read), confirm })

const run = (
  warehouse: ReturnType<typeof fake>,
  changes: Partial<WarehouseOptions> = {},
  window = pair(),
) => summary({ ...options, ...changes }, table, window, warehouse.load)

/** Expects a refusal that names its kind and nothing it was given. */
const refuses = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error) => {
    assert.ok(error instanceof SummaryRefused)
    assert.equal(error.code, code)
    assert.equal(error.cause, undefined)
    const shown = `${error.message} ${JSON.stringify(error)}`
    for (const hidden of [secret, 'SHOPS', 'RAW', 'USD', '1234.5', observed])
      assert.ok(!shown.includes(hidden))
    return true
  })

test('both days come from one bounded statement, after a confirmed sign-out', async () => {
  const warehouse = source()
  assert.deepEqual(await run(warehouse), {
    previous: '1234.5000000000',
    yesterday: '0.0000000001',
    statement,
    observed_at: observed,
  })
  assert.deepEqual(warehouse.calls, ['destroy'])

  const [read, identify, ...others] = warehouse.executed.slice(2) // After the session's own checks.
  assert.equal(identify?.sqlText, 'SELECT LAST_QUERY_ID()')
  assert.deepEqual(others, [])
  assert.equal(read?.parameters['ROWS_PER_RESULTSET'], 2)
  assert.equal(read?.parameters['STATEMENT_TIMEOUT_IN_SECONDS'], 60)
  assert.equal(read?.sqlText.split('"SHOPS"."RAW"."ORDER"').length, 2)
})

test('boundaries are bound in UTC, in the order the statement uses them', async () => {
  const warehouse = source()
  const window = pair()
  await run(warehouse, {}, window)
  const read = warehouse.executed[2]
  const utc = (time: string) => time.replace('Z', '+00:00')
  const { previous, yesterday, currency } = window
  assert.deepEqual(read?.binds, [
    ...['RAW', 'ORDER', 'RAW', 'ORDER', utc(previous.end)],
    ...[previous.start, previous.end, yesterday.start, yesterday.end].map(utc),
    currency,
  ])
  assert.equal(read.sqlText.split('?').length - 1, read.binds.length)
  for (const value of [previous.start, utc(previous.start), currency])
    assert.ok(!read.sqlText.includes(value))
  assert.match(utc(previous.start), /^\d{4}-\d\d-\d\dT00:00:00\.000\+00:00$/)
})

test('days around a clock change are accepted', async () => {
  const windows = [
    pair(191, 167, 24, 0), // The change falls between the two days.
    pair(193, 169, 24, 0),
    pair(192, 168, 24, 1), // The last day is 23 hours long.
    pair(193, 168, 24, 0), // The first is 25.
  ]
  for (const window of windows) await run(source(), {}, window)
})

test('any other request is refused before the driver loads', async () => {
  const ordinary = pair()
  const inexact = (start: string): Pair => ({
    ...ordinary,
    previous: { ...ordinary.previous, start },
  })
  const windows: Pair[] = [
    pair(191, 169, 24, 0), // The first day is 22 hours long.
    pair(192, 168, 23, 1), // The last is.
    pair(193, 168, 23, 0), // Only the starts are too far apart.
    pair(216, 193, 48, 23), // Only the ends are.
    pair(194, 168, 24, 0), // 26 hours.
    pair(168, 144, 24, 0), // Six days apart.
    pair(24, 0, 192, 168), // Reversed.
    pair(144, 120, -24, -48), // Not over yet.
    pair(360, 336, 192, 168), // Older than two weeks.
    inexact(before(192).replace('.000Z', 'Z')),
    inexact(before(192).replace('Z', '+00:00')),
    inexact(before(192).slice(0, 10)),
    inexact(''),
    inexact(secret),
    ...['usd', 'US', 'USDT', '', "USD' OR 1=1"].map((currency) => ({ ...ordinary, currency })),
  ]
  const names = ['', 'raw', '1RAW', 'A.B', 'A"B', 'A B', 'RAW\n', 'RAW$', 'A'.repeat(129)]
  const tables = names.flatMap((name): Table[] => [
    { ...table, database: name },
    { ...table, schema: name },
    { ...table, table: name },
  ])
  const load = () => assert.fail('loaded')
  for (const window of windows)
    await fails(summary(options, table, window, load), 'invalid_request')
  for (const bad of tables) await fails(summary(options, bad, ordinary, load), 'invalid_request')
  await fails(summary({ ...options, host: secret }, table, ordinary, load), 'invalid_request')
})

test('a day without orders is null, not zero', async () => {
  const empty = await run(source(totals(good.with(5, null).with(6, '0'))))
  assert.equal(empty.previous, null)
  assert.equal(empty.yesterday, '0.0000000000')
})

test('amounts keep every digit', async () => {
  const cases = [
    ['1234567890123456789012345678.0123456789', '1234567890123456789012345678.0123456789'],
    ['9'.repeat(38), `${'9'.repeat(38)}.0000000000`],
    ['-12.30', '-12.3000000000'],
    ['-0.00', '0.0000000000'],
    ['007', '7.0000000000'],
  ] as const
  for (const [sent, expected] of cases)
    assert.equal((await run(source(totals(good.with(6, sent))))).yesterday, expected)
})

test('a wrong table or an unsuitable order refuses both days', async () => {
  const cases: [number, string, string][] = [
    [0, '7', 'source'],
    [0, '9', 'source'],
    [1, '0', 'source'],
    [2, '1', 'incomplete'],
    [3, '1', 'duplicate'],
    [4, '1', 'currency'],
  ]
  for (const [index, value, code] of cases) {
    const warehouse = source(totals(good.with(index, value)))
    await refuses(run(warehouse), code)
    assert.deepEqual(warehouse.calls, ['destroy'])
    assert.equal(warehouse.executed.filter((sent) => isIdentify(sent.sqlText)).length, 0)
  }
})

test('a malformed, partial or oversized answer refuses both days', async () => {
  const cell = (index: number, value: unknown) => source(totals(good.toSpliced(index, 1, value)))
  const cases: [ReturnType<typeof fake>, string, string?][] = [
    ...[null, '', '-1', '1.0', 'x'].map((value): [ReturnType<typeof fake>, string] => [
      cell(2, value),
      'query_failed',
    ]),
    ...['1e3', 'NaN', '', '.5', '1.', '1.00000000001', '9'.repeat(39), secret, true].map(
      (value): [ReturnType<typeof fake>, string] => [cell(6, value), 'query_failed'],
    ),
    ...[null, secret, '2026-01-01', observed.replace('Z', '+00:00'), before(1)].map(
      (value): [ReturnType<typeof fake>, string] => [cell(7, value), 'query_failed'],
    ),
    [source({ columns: [['C', 'text']], rows: [['8']] }), 'query_failed'],
    [source({ ...totals(), rows: [] }), 'query_failed'],
    [source({ ...totals(), rows: [good, good] }), 'result_too_large'],
    [source({ ...totals(), returned: 0 }), 'query_failed'],
    [source({ error: failure('100046') }), 'query_failed', '100046'], // Such as an overflow.
    [source(totals(), identity(null)), 'query_failed'],
    [source(totals(), identity(secret)), 'query_failed'],
    [source(totals(), { error: failure('000603') }), 'query_failed', '000603'],
  ]
  for (const [warehouse, code, snowflakeCode] of cases) {
    await fails(run(warehouse), code, snowflakeCode)
    assert.deepEqual(
      warehouse.calls.filter((call) => call === 'destroy'),
      ['destroy'],
    )
  }
})

test('running out of time or a cancellation gives no answer and signs out', async () => {
  const late: [ReturnType<typeof fake>, string[]][] = [
    [source({ hang: true }), ['cancel', 'destroy']],
    [source({ ...totals(), stall: true }), ['stream', 'destroy']],
    [source(totals(), { hang: true }), ['cancel', 'destroy']],
  ]
  for (const [warehouse, calls] of late) {
    await fails(run(warehouse, { deadlineMs: 50 }), 'deadline')
    assert.deepEqual(warehouse.calls, calls)
  }

  const controller = new AbortController()
  const cancelled = source(totals(), { hang: true })
  const running = fails(run(cancelled, { signal: controller.signal }), 'cancelled')
  while (cancelled.executed.length < 4) await new Promise(setImmediate)
  controller.abort(new Error(secret))
  await running
  assert.deepEqual(cancelled.calls, ['cancel', 'destroy'])
})

test('a cancellation during the sign-out still gives no answer', async () => {
  const controller = new AbortController()
  const warehouse = source()
  const load = async () => {
    const driver = await warehouse.load()
    return {
      createConnection: (settings: Parameters<typeof driver.createConnection>[0]) => {
        const connection = driver.createConnection(settings)
        const destroy: typeof connection.destroy = (callback) => {
          controller.abort()
          connection.destroy(callback)
        }
        return { ...connection, destroy }
      },
    }
  }
  await fails(summary({ ...options, signal: controller.signal }, table, pair(), load), 'cancelled')
  assert.deepEqual(warehouse.calls, ['destroy'])
})

test('an unconfirmed sign-out withholds a finished answer', async (t) => {
  const warehouse = source(totals(), identity(), false)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const running = refuses(run(warehouse), 'unconfirmed')
  while (!warehouse.calls.includes('destroy')) await new Promise(setImmediate)
  t.mock.timers.tick(3_000)
  await running
})
