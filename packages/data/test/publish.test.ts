import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import * as data from '../src/index.ts'
import { type Build, PublicationRefused, publicationsIn } from '../src/publication.ts'
import { openRunner, type WarehouseOptions } from '../src/session.ts'
import { fails, IDENTITY, options } from './fake.ts'
import { provePublication } from './publish.ts'
import { type Faults, warehouse } from './warehouse.ts'

const DATABASE = 'dipper_dev'
const SCOPE = `DIPPER_DEV.DIPPER_TEST_${'0A'.repeat(16)}`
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
const prove = ({ load }: ReturnType<typeof warehouse>, changes: Partial<WarehouseOptions> = {}) =>
  provePublication({ ...login, ...changes }, DATABASE, load)
const log = ({ sessions }: ReturnType<typeof warehouse>) => sessions.flatMap(({ log }) => log)
const drops = (model: ReturnType<typeof warehouse>) =>
  log(model).filter((sql) => /\b(DROP|TRUNCATE|DELETE)\b/.test(sql))
const kept = (error: unknown) => {
  assert.ok(error instanceof Error)
  assert.match(error.message, /^The test schema DIPPER_TEST_[\dA-F]{32} may still exist/)
  assert.ok(!error.message.includes('DIPPER_DEV'))
  return true
}

test('a correction beats a late backfill, and crashes neither lose nor repeat a version', async () => {
  const model = warehouse(identity)
  assert.deepEqual(await prove(model), {
    totals: {
      first: '70.0000000000',
      corrected: '75.0000000000',
      afterCrash: '75.0000000000',
      afterLostAnswer: '85.0000000000',
    },
    backfillWaited: true,
    refused: { backfill: 'stale', repeatedOrder: 'duplicate' },
    publications: 3,
    schemaRemoved: true,
  })
  assert.equal(model.schemas.size, 0)
  assert.equal(model.sessions.length, 6)
  assert.ok(model.sessions.every(({ open }) => !open))
  assert.equal(log(model).length, 63)
})

test('it writes only to one new schema, which it alone drops, and never in a transaction', async () => {
  const names = new Set<string>()
  for (const model of [warehouse(identity), warehouse(identity)]) {
    await prove(model)
    const [name = ''] = model.everCreated
    names.add(name)
    assert.equal(model.everCreated.length, 1)
    assert.deepEqual(drops(model), [`DROP SCHEMA DIPPER_DEV.${name} RESTRICT`])
    for (const { log } of model.sessions) {
      let open = false
      for (const sql of log) {
        assert.doesNotMatch(sql, /;|OR REPLACE|IF NOT EXISTS|\b(GRANT|ALTER|MERGE|PUT|GET)\b/)
        for (const [, target] of sql.matchAll(/(DIPPER_DEV\.\w+)/g))
          assert.ok([`DIPPER_DEV.${name}`, 'DIPPER_DEV.INFORMATION_SCHEMA'].includes(target ?? ''))
        if (sql === 'BEGIN TRANSACTION') open = true
        else if (sql === 'COMMIT' || sql === 'ROLLBACK') open = false
        else assert.ok(!open || !/^(CREATE|DROP)/.test(sql))
      }
    }
  }
  assert.equal(names.size, 2)
})

test('any name that is not plainly for testing is refused before the driver loads', async () => {
  for (const name of ['', 'DIPPER', 'DIPPER_DEV_PROD', 'DEV_ADMIN', 'DEV.PUBLIC', '"DEV"', 'DEV\n'])
    for (const [changes, database] of [
      [{}, name],
      [{ user: name }, DATABASE],
      [{ role: name }, DATABASE],
      [{ compute: name }, DATABASE],
    ] as const)
      await fails(
        provePublication({ ...login, ...changes }, database, () => assert.fail('loaded')),
        'invalid_request',
      )
  for (const scope of ['DIPPER_DEV.PUBLIC', `${SCOPE}0`, `${SCOPE}\n`, SCOPE.toLowerCase()])
    assert.throws(() => publicationsIn(scope), { code: 'invalid_request' })
  assert.deepEqual(Object.keys(data).toSorted(), [
    'WarehouseError',
    'openWarehouse',
    'preflightWarehouse',
    'warehouseRecordTotal',
    'warehouseSummary',
  ])
})

test('nothing is created unless the session is exactly the one asked for', async () => {
  for (const [index, value] of [
    [1, 'MYORG-OTHER'],
    [2, 'OTHER_DEV'],
    [3, 'OTHER_DEV'],
    [4, '{"roles":"OTHER_DEV","value":"ALL"}'],
    [5, 'OTHER_DEV'],
    [6, 'OTHER_DEV'],
  ] as const) {
    const model = warehouse(identity.with(index, value))
    await fails(prove(model), 'wrong_session')
    assert.equal(log(model).length, 2)
    assert.equal(model.sessions[0]?.open, false)
  }
})

test('the proof fails if a second publisher does not wait', async () => {
  for (const [unlocked, message] of [
    ['always', /^Error: A build was published, not refused: stale$/],
    // Every answer is right, but the lock did not cause it.
    ['read', /^Error: The backfill did not wait for the correction to commit$/],
  ] as const) {
    const model = warehouse(identity, { unlocked })
    await assert.rejects(prove(model), message)
    assert.equal(model.schemas.size, 0)
  }
})

test('a failure at any step removes the schema and hides the driver error', async () => {
  for (const step of [
    / TABLE .*\.PUBLICATION_ORDER /,
    /^BEGIN/,
    /SET turns/,
    /^WITH base/,
    /^INSERT INTO \S+\.PUBLICATION_DAY/,
    /SET current_publication/,
    /^COMMIT/,
    /^SELECT p\.id/,
  ]) {
    const model = warehouse(identity, { fail: (sql) => (step.test(sql) ? '002003' : undefined) })
    await fails(prove(model), 'query_failed', '002003')
    assert.equal(model.schemas.size, 0)
    assert.equal(drops(model).length, 1)
    assert.ok(model.sessions.every(({ open }) => !open))
  }
})

test('a schema that is not certainly its own is never dropped', async () => {
  const stranger = { owner: 'DIPPER_DEV_ROLE', comment: 'someone else', strangers: 0 }
  // The random name is taken, even by the same role.
  const taken = warehouse(identity, {
    fail: (sql, schemas) => {
      const name = /^CREATE TRANSIENT SCHEMA \w+\.(\w+)/.exec(sql)?.[1]
      if (name === undefined) return undefined
      schemas.set(name, stranger)
      return '002002'
    },
  })
  await assert.rejects(prove(taken), kept)
  assert.deepEqual(drops(taken), [])

  const changes: [number, string][] = [
    [0, 'OTHER_DEV'],
    [1, 'someone else'],
    [2, 'NO'],
    [3, '1'],
  ]
  for (const [index, value] of changes) {
    const model = warehouse(identity, {
      answer: (sql, rows) =>
        sql.startsWith('SELECT s.') ? rows.map((row) => row.with(index, value)) : rows,
    })
    await assert.rejects(prove(model), kept)
    assert.deepEqual(drops(model), [])
  }
})

test('a schema is reported unless it is confirmed gone', async () => {
  const uncertain: Faults[] = [
    { answer: (sql, rows) => (sql.startsWith('SELECT s.') ? [] : rows) },
    { answer: (sql, rows) => (/^SELECT COUNT.*SCHEMATA/.test(sql) ? [['1']] : rows) },
    { fail: (sql) => (sql.startsWith('DROP') ? '003001' : undefined) },
    // The network failed, so the request may still arrive.
    { fail: (sql) => (sql.startsWith('CREATE TRANSIENT SCHEMA') ? '401002' : undefined) },
    // The driver gave up, not Snowflake.
    { fail: (sql) => (sql.startsWith('CREATE TRANSIENT SCHEMA') ? '407002' : undefined) },
  ]
  for (const faults of uncertain) await assert.rejects(prove(warehouse(identity, faults)), kept)

  // Snowflake refused to create it, so there is nothing to report.
  const refused = warehouse(identity, {
    fail: (sql) => (sql.startsWith('CREATE TRANSIENT SCHEMA') ? '003001' : undefined),
  })
  await fails(prove(refused), 'query_failed', '003001')
  assert.deepEqual(drops(refused), [])
})

test('a cancelled or unanswered proof still cleans up', async () => {
  const stop = new AbortController()
  const cancelled = warehouse(identity, {
    hang: (sql) => {
      if (sql.startsWith('WITH base')) stop.abort()
      return stop.signal.aborted && sql.startsWith('WITH base')
    },
  })
  await fails(prove(cancelled, { signal: stop.signal }), 'cancelled')
  assert.equal(cancelled.schemas.size, 0)

  // The schema exists although its answer never came, and its comment proves whose it is.
  const unanswered = warehouse(identity, {
    hang: (sql) => sql.startsWith('CREATE TRANSIENT SCHEMA'),
  })
  await fails(prove(unanswered, { deadlineMs: 100 }), 'deadline')
  assert.equal(unanswered.everCreated.length, 1)
  assert.equal(unanswered.schemas.size, 0)
})

test('an unconfirmed sign-out fails the proof', async (t) => {
  for (const unconfirmed of [3, 6]) {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const model = warehouse(identity, { confirm: (session) => session !== unconfirmed })
    let settled = false
    const failed = assert
      .rejects(prove(model), /^Error: Snowflake did not confirm every sign-out for DIPPER_TEST_/)
      .finally(() => (settled = true))
    while (!settled) {
      await new Promise(setImmediate)
      if (model.sessions[unconfirmed - 1]?.open === false) t.mock.timers.tick(3_000)
    }
    await failed
    t.mock.timers.reset()
  }
})

const first: Build = {
  run: randomUUID(),
  replaces: null,
  from: '2026-03-02',
  until: '2026-03-04',
  observedAt: '2026-03-04T08:00:00.000Z',
  orders: [
    { id: '1', day: '2026-03-02', subtotal: '0.1', channel: 'web' },
    { id: '2', day: '2026-03-03', subtotal: '0.2', channel: 'store' },
  ],
}
const refusal = (code: string) => (error: unknown) =>
  error instanceof PublicationRefused && error.code === code

test('each rule refuses a build and leaves the version, checkpoint and total alone', async (t) => {
  const model = warehouse(identity)
  const runner = await openRunner(login, model.load, DATABASE)
  t.after(() => runner.close())
  const { publish, current, find } = publicationsIn(SCOPE)
  const id = await publish(runner, first)
  const before = await current(runner)
  assert.deepEqual(before, {
    ...{ id, sequence: 1, turns: 1, checkpoint: first.observedAt },
    ...{ orders: 2, total: '0.3000000000' },
  })

  const monday = { ...first, replaces: id, until: '2026-03-03', orders: first.orders.slice(0, 1) }
  const [one] = monday.orders
  assert.ok(one)
  const refused: [string, Partial<Build>][] = [
    ['stale', { replaces: null }],
    ['stale', { replaces: randomUUID() }],
    ['older', { observedAt: '2026-03-04T07:59:59.999Z' }],
    ['missing', { orders: [] }],
    // Order 2 is on Tuesday, which this build does not replace.
    ['duplicate', { orders: [one, { ...one, id: '2' }] }],
    ['duplicate', { orders: [one, one] }],
    ['conflict', { run: first.run }],
    ['invalid', { orders: [{ ...one, day: '2026-03-03' }] }],
    ['invalid', { orders: [{ ...one, subtotal: '0.10000000001' }] }],
    ['invalid', { until: '2026-02-30' }],
    ['invalid', { until: monday.from }],
    ['invalid', { observedAt: '2026-03-04T08:00:00Z' }],
    ['invalid', { run: 'run' }],
  ]
  for (const [code, changes] of refused) {
    const build = { ...monday, run: randomUUID(), ...changes }
    await assert.rejects(publish(runner, build), refusal(code), code)
    assert.deepEqual(await current(runner), before)
    if (code !== 'conflict') assert.equal(await find(runner, build.run), undefined)
  }

  // Moving an order between days works when the build replaces both.
  const moved = first.orders.map((order) => ({ ...order, day: '2026-03-03' }))
  const next = { ...first, run: randomUUID(), replaces: id, orders: moved }
  const second = await publish(runner, next)
  assert.notEqual(second, id)
  // Repeating either build returns its own version and writes nothing.
  const versions = model.state.versions.length
  assert.equal(await publish(runner, first), id)
  assert.equal(await publish(runner, next), second)
  assert.equal(model.state.versions.length, versions)
  assert.equal((await current(runner)).id, second)
  // The old version is still there, unchanged.
  const old = model.state.orders.filter(({ publication }) => publication === id)
  assert.deepEqual(
    old.map(({ day }) => day),
    ['2026-03-02', '2026-03-03'],
  )
})

test('a write that changes the wrong number of rows, or a lost pointer, stops the publication', async (t) => {
  const { publish } = publicationsIn(SCOPE)
  for (const [step, rows] of [
    [/SET turns/, [['0']]],
    [/^INSERT INTO \S+\.PUBLICATION\n/, [['0']]],
    [/^INSERT INTO \S+\.PUBLICATION_DAY/, [['1']]],
    [/^INSERT INTO \S+\.PUBLICATION_ORDER/, [['3']]],
    [/SET current_publication/, [['0']]],
    [/^WITH base/, [[null, null, '0', '1', null, null, '0', '0', '0', '0']]],
    [/^WITH base/, []],
  ] as const) {
    const model = warehouse(identity, {
      answer: (sql, given) => (step.test(sql) ? rows.map((row) => [...row]) : given),
    })
    const runner = await openRunner(login, model.load, DATABASE)
    t.after(() => runner.close())
    await fails(publish(runner, first), 'query_failed')
    assert.equal(model.state.current, null)
    assert.equal(log(model).at(-1), 'ROLLBACK')
  }
})

test('a lost statement reply retires the session without issuing a competing rollback', async (t) => {
  for (const lost of [
    /^BEGIN/,
    /SET turns/,
    /^INSERT INTO \S+\.PUBLICATION\n/,
    /SET current_publication/,
    /^COMMIT/,
  ]) {
    const model = warehouse(identity, { fail: (sql) => (lost.test(sql) ? '401002' : undefined) })
    const runner = await openRunner(login, model.load, DATABASE)
    t.after(() => runner.close())
    const { publish, current } = publicationsIn(SCOPE)
    await fails(publish(runner, first), 'unavailable', '401002')
    assert.equal(model.sessions[0]?.open, false)
    assert.match(log(model).at(-1) ?? '', lost)
    await fails(current(runner), 'closed')
  }
})

test('a failed rollback ends the session, so the dataset does not stay locked', async (t) => {
  const model = warehouse(identity, {
    fail: (sql) => (/^(ROLLBACK|INSERT)/.test(sql) ? '002003' : undefined),
  })
  const runner = await openRunner(login, model.load, DATABASE)
  t.after(() => runner.close())
  await fails(publicationsIn(SCOPE).publish(runner, first), 'query_failed', '002003')
  assert.equal(model.sessions[0]?.open, false)
})

test('the SQL takes the lock first and states each rule', async (t) => {
  const model = warehouse(identity)
  const runner = await openRunner(login, model.load, DATABASE)
  t.after(() => runner.close())
  await publicationsIn(SCOPE).publish(runner, first)
  const [begin, turn, check, , days, orders, move, commit] = log(model).slice(2)
  // The model does not run SQL, so these are the parts whose loss it could not notice.
  assert.equal(begin, 'BEGIN TRANSACTION')
  assert.equal(turn, `UPDATE ${SCOPE}.PUBLICATION_CONTROL SET turns = turns + 1`)
  for (const rule of [
    'JOIN base b ON o.publication = b.current_publication',
    'WHERE kept AND id IN (SELECT id FROM loaded)',
    'WHERE NOT kept AND id NOT IN (SELECT id FROM loaded)',
    'ON r.run = ?',
  ])
    assert.ok(check?.includes(rule), rule)
  for (const insert of [days, orders])
    assert.match(insert ?? '', /WHERE publication = \?::VARCHAR AND \(day < .* OR day >= .*\)\n/)
  assert.match(move ?? '', /\nWHERE current_publication IS NOT DISTINCT FROM \?::VARCHAR$/)
  assert.equal(commit, 'COMMIT')
})
