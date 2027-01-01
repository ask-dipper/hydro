import assert from 'node:assert/strict'
import { test } from 'node:test'
import { preflight, type ProbeTable } from '../src/preflight.ts'
import { type Answer, failure, fails, fake, IDENTITY, options, secret } from './fake.ts'

const table: ProbeTable = { database: 'DEV_DB', schema: '_RAW', table: 'ORDERS_2' }
const counted = (...rows: unknown[]): Answer => ({ columns: [['COUNT(*)', 'fixed']], rows })
const sql = 'SELECT COUNT(*) FROM (SELECT 1 FROM DEV_DB._RAW.ORDERS_2 LIMIT 1)'

test('a preflight runs one fixed statement in a verified session and signs out', async () => {
  for (const [count, hasRows] of [
    ['0', false],
    ['1', true],
  ] as const) {
    const warehouse = fake({ answer: counted([count]) })
    assert.equal(await preflight(options, table, warehouse.load), hasRows)
    assert.equal(warehouse.executed.length, 3) // Secondary roles, identity, then this.
    const sent = warehouse.executed[2]
    assert.equal(sent?.sqlText, sql)
    assert.deepEqual(sent.binds, [])
    assert.equal(sent.parameters['MULTI_STATEMENT_COUNT'], 1)
    assert.deepEqual(warehouse.calls, ['destroy'])
  }
})

test('a table that is not three plain upper-case names is refused before the driver loads', async () => {
  const bad = [
    '',
    'orders',
    '1ORDERS',
    'A.B',
    'A B',
    'A$B',
    '"A"',
    'A;DROP',
    'A--',
    'A\n',
    'É',
    'A'.repeat(129),
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a caller's types can be wrong
    ['ORDERS'] as unknown as string,
  ]
  for (const part of ['database', 'schema', 'table'])
    for (const value of bad)
      await fails(
        preflight(options, { ...table, [part]: value }, () => assert.fail('loaded')),
        'invalid_request',
      )
  const longest = fake({ answer: counted(['1']) })
  assert.equal(await preflight(options, { ...table, table: 'A'.repeat(128) }, longest.load), true)
})

test('the table is never read when the address or the session is not the approved one', async () => {
  const load = () => assert.fail('loaded')
  await fails(
    preflight({ ...options, host: 'myorg-my-prod.example.com' }, table, load),
    'invalid_request',
  )
  const wrong = { identity: IDENTITY.with(2, 'ACCOUNTADMIN'), answer: counted(['1']) }
  const warehouse = fake(wrong)
  await fails(preflight(options, table, warehouse.load), 'wrong_session')
  assert.equal(warehouse.executed.length, 2)
  assert.deepEqual(warehouse.calls, ['destroy'])
})

test('any answer but a single 0 or 1 fails, without its contents, and signs out', async () => {
  const two: Answer['columns'] = [
    ['A', 'fixed'],
    ['B', 'fixed'],
  ]
  const cases: [Answer, string, string?][] = [
    [counted(), 'query_failed'],
    [counted(['2']), 'query_failed'],
    [counted(['-1']), 'query_failed'],
    [counted(['1.0']), 'query_failed'],
    [counted(['']), 'query_failed'],
    [counted([null]), 'query_failed'],
    [counted([true]), 'query_failed'],
    [counted([secret]), 'query_failed'],
    [counted([]), 'query_failed'],
    [counted(['1'], ['1']), 'result_too_large'],
    [{ ...counted(['1']), returned: 0 }, 'query_failed'],
    [{ columns: two, rows: [['1', '1']] }, 'query_failed'],
    [{ columns: [['A', 'variant']], rows: [['1']] }, 'unsupported_result'],
    [{ error: failure('002003') }, 'query_failed', '002003'],
  ]
  for (const [answer, code, snowflakeCode] of cases) {
    const warehouse = fake({ answer })
    await fails(preflight(options, table, warehouse.load), code, snowflakeCode)
    assert.equal(warehouse.calls.at(-1), 'destroy', JSON.stringify(answer))
  }
})

test('a read that hangs is cancelled at the deadline', async () => {
  const warehouse = fake({ answer: { hang: true } })
  await fails(preflight({ ...options, deadlineMs: 50 }, table, warehouse.load), 'deadline')
  assert.deepEqual(warehouse.calls, ['cancel', 'destroy'])
})

test('a good answer is withheld when Snowflake does not confirm the sign-out', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const warehouse = fake({ answer: counted(['1']), confirm: false })
  const refused = fails(preflight(options, table, warehouse.load), 'unavailable')
  for (let i = 0; i < 100 && !warehouse.calls.length; i++) await new Promise(setImmediate)
  t.mock.timers.tick(3_000)
  await refused
  assert.deepEqual(warehouse.calls, ['destroy'])
})
