import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { WarehouseOptions } from '../src/session.ts'
import { type Answer, failure, fails, fake, IDENTITY, options, secret } from './fake.ts'
import { stageOrders } from './stage.ts'

const DATABASE = 'dipper_dev'
const login: WarehouseOptions = {
  ...options,
  user: 'DIPPER_TEST',
  role: 'dipper_dev_role',
  compute: 'SANDBOX',
}
const identity = IDENTITY.with(2, 'DIPPER_DEV_ROLE')
  .with(3, 'SANDBOX')
  .with(5, 'DIPPER_TEST')
  .with(6, 'DIPPER_DEV')
const DAY = ['2026-03-08T07:00:00Z', '2026-03-09T06:00:00Z', '4', '2', '120.00']
const created: Answer = { columns: [['status', 'text']], rows: [['created']] }
const totals = (...rows: unknown[]): Answer => ({
  columns: [
    ['A', 'text'],
    ['B', 'text'],
    ['C', 'fixed'],
    ['D', 'fixed'],
    ['E', 'fixed'],
  ],
  rows,
})
const warehouse = (total = totals(DAY), create = created, more: Parameters<typeof fake>[0] = {}) =>
  fake({ identity, answer: (sql) => (sql.startsWith('CREATE') ? create : total), ...more })
const stage = ({ load }: ReturnType<typeof fake>, changes: Partial<WarehouseOptions> = {}) =>
  stageOrders({ ...login, ...changes }, DATABASE, load)

test('the report holds the day and its exact total, and no names', async () => {
  const first = warehouse()
  assert.deepEqual(await stage(first), {
    roleVerified: true,
    date: '2026-03-08',
    timezone: 'America/Denver',
    range: { start: '2026-03-08T07:00:00Z', end: '2026-03-09T06:00:00Z' },
    rows: 2,
    total: '120.00',
  })
  assert.deepEqual(first.calls, ['destroy'])
  assert.equal(Reflect.get(first.settings(), 'database'), DATABASE)
})

test('the only write is one new temporary table with a name of its own', async () => {
  const tables = new Set<string>()
  for (const session of [warehouse(), warehouse()]) {
    await stage(session)
    const [secondary, verify, create, read, ...others] = session.executed.map((e) => e.sqlText)
    assert.equal(secondary, 'USE SECONDARY ROLES NONE')
    assert.match(verify ?? '', /^SELECT CURRENT_ACCOUNT\(\)[^;]*CURRENT_DATABASE\(\)$/)
    const table =
      /^CREATE TEMPORARY TABLE (DIPPER_DEV\.PUBLIC\.DIPPER_TEST_[\dA-F]{32}) AS\nSELECT /
    const name = table.exec(create ?? '')?.[1] ?? assert.fail(create)
    assert.match(create ?? '', /\nFROM VALUES\n[^;a-z]*$/) // Literals, so no other table is read.
    assert.match(read ?? '', /^WITH bounds AS [^;]*$/)
    assert.ok(read?.includes(`FROM ${name} CROSS JOIN bounds`))
    assert.deepEqual(others, [])
    tables.add(name)
  }
  assert.equal(tables.size, 2)
})

test('the synthetic orders sit on both edges of a 23-hour day', async () => {
  const session = warehouse()
  await stage(session)
  const start = Temporal.PlainDate.from('2026-03-08').toZonedDateTime('America/Denver')
  const end = start.add({ days: 1 })
  assert.equal(start.until(end, { largestUnit: 'hour' }).hours, 23)
  const orders = [...(session.executed[2]?.sqlText ?? '').matchAll(/\('([^']+)', ([\d.]+)\)/g)].map(
    ([, at, amount]) => ({
      sinceStart: Number(Temporal.Instant.from(`${at}Z`).epochNanoseconds - start.epochNanoseconds),
      beforeEnd: Number(end.epochNanoseconds - Temporal.Instant.from(`${at}Z`).epochNanoseconds),
      amount,
    }),
  )
  const day = 23 * 3_600_000_000_000
  assert.deepEqual(orders, [
    { sinceStart: -1000, beforeEnd: day + 1000, amount: '1.00' },
    { sinceStart: 0, beforeEnd: day, amount: '100.00' },
    { sinceStart: day - 1000, beforeEnd: 1000, amount: '20.00' },
    { sinceStart: day, beforeEnd: 0, amount: '7.00' },
  ])
})

test('any name that is not plainly for testing is refused before the driver loads', async () => {
  const bad = [
    '',
    'DIPPER',
    'DEVICES',
    'LATEST',
    'DIPPER-DEV',
    'DIPPER_DEV_PROD',
    'TEST_PRODUCTION',
    'dev_admin',
    'DEV_ACCOUNTADMIN',
    'DEV.PUBLIC',
    '"DEV"',
    'DEV; DROP TABLE x',
    'DEV\n',
    '1_DEV',
    'DEV_$1',
    `DEV_${'X'.repeat(252)}`,
  ]
  const refused = (changes: Partial<WarehouseOptions>, database = DATABASE) =>
    fails(
      stageOrders({ ...login, ...changes }, database, () => assert.fail('loaded')),
      'invalid_request',
    )
  for (const name of bad) {
    await refused({}, name)
    await refused({ user: name })
    await refused({ role: name })
    await refused({ compute: name })
  }
})

test('nothing is created unless the session is exactly the one asked for', async () => {
  const wrong: [number, string | null][] = [
    [1, 'MYORG-OTHER'],
    [2, 'OTHER_DEV'],
    [3, 'OTHER_DEV'],
    [4, '{"roles":"OTHER_DEV","value":"ALL"}'],
    [5, 'OTHER_DEV'],
    [6, 'OTHER_DEV'],
    [6, null],
  ]
  for (const [index, value] of wrong) {
    const session = warehouse(undefined, undefined, { identity: identity.with(index, value) })
    await fails(stage(session), 'wrong_session')
    assert.equal(session.executed.length, 2)
    assert.deepEqual(session.calls, ['destroy'])
  }
})

test('any other range, count or total fails and still signs out', async () => {
  const row: (string | null)[] = DAY
  const changes: [number, string | null][] = [
    [0, '2026-03-08T06:00:00Z'],
    [1, '2026-03-09T07:00:00Z'],
    [2, '3'],
    [3, '3'],
    [4, '127.00'],
    [4, '120'],
    [4, null],
  ]
  const answers = [totals(), ...changes.map(([index, value]) => totals(row.with(index, value)))]
  for (const answer of answers) {
    const session = warehouse(answer)
    await assert.rejects(stage(session), /^Error: The staged orders do not add up/)
    assert.deepEqual(session.calls, ['destroy'])
  }
})

test('a failed or interrupted statement signs out and hides the driver error', async () => {
  const refused = warehouse(undefined, { error: failure('003001') })
  await fails(stage(refused), 'query_failed', '003001')
  assert.equal(refused.executed.length, 3) // It never reads a table it could not create.
  assert.deepEqual(refused.calls, ['destroy'])

  const unread = warehouse({ error: failure('002003') })
  await fails(stage(unread), 'query_failed', '002003')
  assert.deepEqual(unread.calls, ['destroy'])

  const hung = warehouse(undefined, { hang: true })
  await fails(stage(hung, { deadlineMs: 50 }), 'deadline')
  assert.deepEqual(hung.calls, ['cancel', 'destroy'])
})

test('an unconfirmed sign-out fails the proof, whatever else happened', async (t) => {
  for (const [total, cause] of [
    [totals(DAY), undefined],
    [{ error: failure('002003') }, 'query_failed'],
  ] as const) {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const session = warehouse(total, created, { confirm: false })
    const proof = stage(session)
    const failed = assert.rejects(proof, (error: Error) => {
      assert.match(error.message, /did not confirm the sign-out/)
      assert.equal(error.cause && Reflect.get(error.cause, 'code'), cause)
      assert.ok(!`${error.stack} ${JSON.stringify(error.cause)}`.includes(secret))
      return true
    })
    while (!session.calls.includes('destroy')) await new Promise(setImmediate)
    t.mock.timers.tick(3_000)
    await failed
    t.mock.timers.reset()
  }
})
