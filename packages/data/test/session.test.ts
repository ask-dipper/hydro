import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openSession, type Query, type WarehouseOptions } from '../src/session.ts'
import { type Answer, failure, fails, fake, IDENTITY, key, options, secret } from './fake.ts'

const select: Query = { sql: 'SELECT ?', maxRows: 2 }

test('a session uses only what it was given and drops secondary roles first', async () => {
  const warehouse = fake()
  const session = await warehouse.open()
  assert.deepEqual(warehouse.settings(), {
    host: options.host,
    account: options.account,
    username: 'DIPPER',
    authenticator: 'SNOWFLAKE_JWT',
    privateKey: options.privateKey,
    role: 'reader',
    warehouse: 'APPS',
    queryTag: options.queryTag,
    application: 'Dipper',
    timeout: 60_000,
    sfRetryMaxLoginRetries: 1,
    resultPrefetch: 1,
    clientSessionKeepAlive: false,
    representNullAsStringNull: false,
    clientConfigFile: '',
  })
  assert.deepEqual(Object.keys(session), ['query', 'close']) // Nothing that runs other SQL.
  assert.equal(warehouse.executed[0]?.sqlText, 'USE SECONDARY ROLES NONE')
  assert.equal(await session.close(), true)
  assert.equal(await session.close(), true)
  assert.deepEqual(warehouse.calls, ['destroy'])
  await fails(session.query(select), 'closed')
  assert.equal(warehouse.executed.length, 2)
})

test('invalid settings are refused before the driver loads', async () => {
  const bad: Partial<WarehouseOptions>[] = [
    { host: 'myorg-my-prod.example.com' },
    { host: 'example.com/myorg-my-prod.snowflakecomputing.com' },
    { host: 'myorg-my-prod.snowflakecomputing.com.example.com' },
    { host: 'myorg-my-prod.snowflakecomputing.com:8443' },
    { host: 'other.snowflakecomputing.com' },
    { account: 'other' },
    { user: '' },
    { role: '' },
    { role: 'READER"; DROP' },
    { compute: '' },
    { queryTag: 'refund for Ana' },
    { deadlineMs: 0 },
    { deadlineMs: 600_001 },
    { deadlineMs: Number.NaN },
    { privateKey: secret },
    { privateKey: key('ec') },
  ]
  for (const change of bad)
    await fails(
      openSession({ ...options, ...change }, () => assert.fail('loaded')),
      'invalid_request',
    )
})

test('a session with another identity or more roles is closed', async () => {
  const wrong: [number, string | null][] = [
    [1, 'MYORG-OTHER'],
    [2, 'ACCOUNTADMIN'],
    [2, null],
    [3, 'OTHER'],
    [3, null],
    [4, '{"roles":"ADMIN","value":"ALL"}'],
    [4, null],
    [4, 'none'],
    [4, '{"roles":"","value":"ALL"}'],
    [4, '{"roles":""}'],
    [5, 'OTHER'],
    [5, null],
  ]
  for (const [index, value] of wrong) {
    const warehouse = fake({ identity: IDENTITY.with(index, value) })
    await fails(warehouse.open(), 'wrong_session')
    assert.deepEqual(warehouse.calls, ['destroy'])
  }
})

test('an account locator also identifies the account', async () => {
  const session = await fake().open({
    host: 'xy12345.us-east-1.snowflakecomputing.com',
    account: 'xy12345',
  })
  await session.close()
})

test('sign-in failures say what kind without the driver error', async () => {
  const refuse = (code: unknown) => fake({ connect: (callback) => callback(failure(code)) })
  await fails(refuse('390144').open(), 'sign_in_refused', '390144')
  await fails(refuse(401001).open(), 'unavailable', '401001')
  await fails(refuse(secret).open(), 'sign_in_refused')
  await fails(
    openSession(options, () => Promise.reject(failure(1))),
    'driver_failed',
  )
})

test('numbers keep every digit, and values stay separate from SQL', async () => {
  const warehouse = fake({
    answer: {
      columns: [
        ['TOTAL', 'fixed'],
        ['TOTAL', 'real'],
        ['NAME', 'text'],
        ['OPEN', 'boolean'],
      ],
      rows: [
        ['12345678901234567890123456789012345.67', '0.1', 'NULL', true],
        [null, null, null, null],
      ],
    },
  })
  const session = await warehouse.open()
  const binds = ["x' OR 1=1", 7, 0.5, false, null]
  const result = await session.query({ ...select, binds })
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    columns: ['TOTAL', 'TOTAL', 'NAME', 'OPEN'],
    rows: [
      ['12345678901234567890123456789012345.67', '0.1', 'NULL', true],
      [null, null, null, null],
    ],
  })
  const sent = warehouse.executed.at(-1)
  assert.equal(sent?.sqlText, 'SELECT ?')
  assert.deepEqual(sent?.binds, binds)
  assert.deepEqual(sent?.fetchAsString, ['Number'])
  assert.deepEqual(sent?.parameters, {
    STATEMENT_TIMEOUT_IN_SECONDS: 60,
    STATEMENT_QUEUED_TIMEOUT_IN_SECONDS: 60,
    ROWS_PER_RESULTSET: 3,
    MULTI_STATEMENT_COUNT: 1,
  })
  await session.close()
})

test('only a bounded SELECT with plain values reaches Snowflake', async () => {
  const warehouse = fake()
  const session = await warehouse.open()
  const nested: unknown[] = [['a'], ['b']] // The driver would treat these as a bulk insert.
  const bad: Partial<Query>[] = [
    { sql: 'PUT file:///etc/passwd @~' },
    { sql: "  get @~ 'file:///tmp'" },
    { sql: 'USE ROLE ACCOUNTADMIN' },
    { sql: 'DELETE FROM orders' },
    { sql: 'SELECTED' },
    { maxRows: 0 },
    { maxRows: 10_001 },
    { maxRows: 1.5 },
    { binds: [Number.NaN] },
    { binds: [2 ** 53] },
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a caller's types can be wrong
    { binds: nested as string[] },
  ]
  for (const change of bad) await fails(session.query({ ...select, ...change }), 'invalid_request')
  assert.equal(warehouse.executed.length, 2)
  await session.close()
})

test('a result that is too large, incomplete or of another type fails whole', async () => {
  const text: Answer['columns'] = [['A', 'text']]
  const cases: [Answer, string, string?][] = [
    [{ columns: text, rows: [['1'], ['2'], ['3']] }, 'result_too_large'],
    [{ columns: text, rows: [['1'], ['2'], ['3']], returned: 2 }, 'result_too_large'],
    [{ columns: text, rows: [['x'.repeat(8_000_001)]] }, 'result_too_large'],
    [{ columns: text, rows: [['1']], returned: 2 }, 'query_failed'],
    [{ columns: text, rows: [[{ a: 1 }]] }, 'query_failed'],
    [{ columns: text, rows: [[1]] }, 'query_failed'],
    [{ columns: [['A', 'variant']], rows: [] }, 'unsupported_result'],
    [{ columns: [['A', 'timestamp_ltz']], rows: [] }, 'unsupported_result'],
    [{}, 'query_failed'],
    [{ error: failure('002003') }, 'query_failed', '002003'],
    [{ error: failure(401002) }, 'unavailable', '401002'],
  ]
  for (const [answer, code, snowflakeCode] of cases) {
    const session = await fake({ answer }).open()
    await fails(session.query(select), code, snowflakeCode)
    await session.close()
  }
})

test('the deadline, a signal and close each cancel the query, then sign out', async () => {
  const controller = new AbortController()
  const deadline = fake({ answer: { hang: true } })
  const cancelled = fake({ answer: { hang: true } })
  const closed = fake({ answer: { hang: true } })

  const first = await deadline.open({ deadlineMs: 50 })
  await fails(first.query(select), 'deadline')
  assert.equal(await first.close(), true)

  const second = await cancelled.open({ signal: controller.signal })
  const waiting = second.query(select)
  await fails(second.query(select), 'invalid_request') // One at a time.
  controller.abort(new Error(secret))
  await fails(waiting, 'cancelled')
  assert.equal(await second.close(), true)

  const third = await closed.open()
  const running = third.query(select)
  const closing = third.close()
  await fails(running, 'closed')
  assert.equal(await closing, true)

  for (const { calls } of [deadline, cancelled, closed])
    assert.deepEqual(calls, ['cancel', 'destroy'])
})

test('the deadline stops a result that is still arriving', async () => {
  const warehouse = fake({ answer: { columns: [['A', 'text']], returned: 1, stall: true } })
  const session = await warehouse.open({ deadlineMs: 50 })
  await fails(session.query(select), 'deadline')
  await session.close()
  assert.deepEqual(warehouse.calls, ['stream', 'destroy'])
})

test('an idle session signs out at its deadline', async () => {
  const warehouse = fake()
  const session = await warehouse.open({ deadlineMs: 50 })
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.deepEqual(warehouse.calls, ['destroy'])
  await fails(session.query(select), 'deadline')
})

test('a sign-in that hangs ends at the deadline and still signs out', async () => {
  const warehouse = fake({ connect: () => undefined })
  await fails(warehouse.open({ deadlineMs: 50 }), 'deadline')
  assert.deepEqual(warehouse.calls, ['destroy'])
  const aborted = fake()
  await fails(aborted.open({ signal: AbortSignal.abort() }), 'cancelled')
  assert.deepEqual(aborted.calls, [])
})

test('close reports when Snowflake does not confirm', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const session = await fake({ answer: { hang: true }, confirm: false }).open()
  const running = session.query(select)
  const closing = session.close()
  await fails(running, 'closed')
  t.mock.timers.tick(3_000) // The cancel.
  await new Promise(setImmediate)
  t.mock.timers.tick(3_000) // The sign-out.
  assert.equal(await closing, false)
})
