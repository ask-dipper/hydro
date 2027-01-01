import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { operations } from '../packages/work/src/index.ts'
import { readers, warehouseProbe } from '../packages/server/src/connectors.ts'
import { publish } from './support/changes.ts'
import { field, fixture, id } from './support/flow.ts'
import { refused, result, success } from './support/headless.ts'
import type { SnowflakeMode } from './support/intercept-snowflake.ts'
import { workspace } from './support/workspace.ts'

import { settings, probe } from './support/warehouse.ts'

const sql = 'SELECT COUNT(*) FROM (SELECT 1 FROM PROBE_DB.PROBE_SCHEMA.PROBE_TABLE LIMIT 1)'
const both = ['connection.test', 'connection.verify']

const link = (name: string, connector = 'snowflake', account = 'demo') => ({
  kind: 'connection',
  name,
  connector,
  account,
})
const policy = (name: string, operation: string, rule: object) => ({
  kind: 'policy',
  name,
  applies_to: [operation],
  on: ['connection/' + name],
  rule,
})
const on = (...names: string[]) => names.map((name) => 'connection/' + name)

async function warehouse(t: TestContext) {
  const base = workspace()
  const files = {
    ...base,
    support: {
      ...base.support,
      allows: [
        ...base.support.allows,
        { may: both, on: on('store', 'orders', 'shop', 'unbound') },
        {
          may: ['warehouse.compare'],
          on: on('store', 'orders', 'unbound', 'stopped', 'untested', 'reviewed'),
        },
        { may: ['connection.test'], on: on('stopped', 'untested', 'reviewed') },
        { may: ['connection.test'], on: on('testable') },
        { may: ['connection.verify'], on: on('verifiable') },
      ],
    },
    store: link('store'),
    testable: link('testable'),
    verifiable: link('verifiable'),
    unbound: link('unbound', 'snowflake', 'missing'),
    orders: link('orders', 'shopify'),
    stopped: link('stopped'),
    untested: link('untested'),
    reviewed: link('reviewed'),
    stop: policy('stopped', 'connection.verify', { block: true }),
    halt: policy('untested', 'connection.test', { block: true }),
    ask: policy('reviewed', 'connection.verify', { require_approval: 'group/finance' }),
    report: {
      ...policy('reviewed', 'warehouse.compare', { require_approval: 'group/finance' }),
      name: 'report',
    },
    no_report: { ...policy('stopped', 'warehouse.compare', { block: true }), name: 'no_report' },
  }
  const f = await fixture(true, files)
  t.after(f.close)
  const preload = new URL('./support/intercept-snowflake.ts', import.meta.url)
  preload.searchParams.set('at', f.app.home)
  const calls = join(f.app.home, 'calls')
  const mode = async (next: SnowflakeMode) => {
    await writeFile(join(f.app.home, 'mode'), next)
    await writeFile(calls, '')
  }
  const start = async (options: object) => {
    await f.app.stop()
    await f.app.start(f.accounts, preload.href, {
      DIPPER_WAREHOUSES: JSON.stringify({ demo: options }),
    })
  }
  await mode('rows')
  await start({
    ...settings,
    probe,
    comparison: { source: probe, timezone: 'America/Denver', currency: 'USD' },
  })
  await f.login('admin')
  return {
    ...f,
    mode,
    start,
    /** What reached the driver, and how many processes sent it. */
    async sent() {
      const lines = (await readFile(calls, 'utf8')).split('\n').filter(Boolean)
      const entries = lines.map((line): unknown[] => {
        const entry: unknown = JSON.parse(line)
        assert.ok(Array.isArray(entry))
        return entry
      })
      return { calls: entries.map((e) => e[1]), processes: new Set(entries.map((e) => e[0])).size }
    },
    verify: (actor: 'maya' | 'sam' | 'admin', connection = 'store') =>
      f.call(actor, 'connection.verify', { connection }),
    status: async () => field(await f.get('maya', 'status'), 'warehouse'),
  }
}

test('a preflight reads only the host table, once, and says nothing else about it', async (t) => {
  const f = await warehouse(t)
  const seen: unknown[] = []
  for (const mode of ['rows', 'empty'] as const) {
    await f.mode(mode)
    const reply = await f.verify('maya')
    seen.push(reply.stdout, reply.stderr)
    assert.deepEqual(result(reply), {
      connection: 'connection/store',
      account: 'demo',
      verified: true,
      has_rows: mode === 'rows',
    })
    const { calls, processes } = await f.sent()
    assert.equal(processes, 1)
    assert.equal(calls.length, 4)
    assert.equal(calls[0], 'USE SECONDARY ROLES NONE')
    assert.deepEqual(calls.slice(2), [sql, 'destroy'])
  }
  // It is no evidence for the passive status, and a test never reads the table.
  assert.equal(await f.status(), 'unchecked')
  await f.mode('rows')
  assert.partialDeepStrictEqual(await f.get('maya', 'connection.test', { connection: 'store' }), {
    ready: true,
  })
  assert.ok(!(await f.sent()).calls.includes(sql))
  assert.equal(await f.status(), 'ready')

  for (const mode of ['refuse', 'wrong_role', 'exit'] as const) {
    await f.mode(mode)
    const reply = await f.verify('maya')
    seen.push(reply.stdout, reply.stderr)
    refused(reply, 'unavailable')
    const { calls } = await f.sent()
    assert.equal(calls.includes(sql), mode !== 'wrong_role')
    assert.equal(calls.at(-1), mode === 'exit' ? sql : 'destroy')
  }
  await f.start({ ...settings, probe })
  refused(await f.verify('maya'), 'unavailable')
  assert.equal(await f.status(), 'unchecked')

  const { rows } = await f.app.pool.query('select * from audit_event')
  const observed = f.app.logs + JSON.stringify([rows, seen])
  for (const value of [...Object.values(settings), ...Object.values(probe), 'COUNT(*)'])
    assert.ok(!observed.includes(value))
  const outcomes = await f.app.pool.query(
    `select outcome,count(*)::int from audit_event
    where operation='connection.verify' and target='connection/store' group by 1 order by 1`,
  )
  assert.deepEqual(outcomes.rows, [
    { outcome: 'ok', count: 2 },
    { outcome: 'reading', count: 6 },
    { outcome: 'unavailable', count: 4 },
  ])
})

test('a preflight that is not allowed, configured or well formed starts nothing', async (t) => {
  const f = await warehouse(t)
  refused(await f.verify('sam'), 'forbidden')
  // Either grant alone is not enough, and a missing connection looks the same.
  refused(await f.verify('maya', 'testable'), 'forbidden')
  refused(await f.verify('maya', 'verifiable'), 'forbidden')
  refused(await f.verify('maya', 'absent'), 'forbidden')
  // Policies on either operation also bind administrators.
  for (const name of ['stopped', 'untested', 'reviewed'])
    refused(await f.verify('admin', name), 'blocked')
  // Another connector never borrows the warehouse behind the same alias.
  for (const name of ['orders', 'shop', 'unbound']) refused(await f.verify('maya', name), 'blocked')
  for (const extra of [{ table: 'OTHER' }, { probe }, { sql }, { account: 'demo' }])
    refused(
      await f.call('maya', 'connection.verify', { connection: 'store', ...extra }),
      'invalid_input',
    )
  refused(await f.call('maya', 'connection.verify', {}), 'invalid_input')
  await publish(f, { put: [workspace().support] })
  refused(await f.verify('maya'), 'forbidden')
  // Without a host table there is nothing to read, though the connection can still be tested.
  await f.start(settings)
  refused(await f.verify('admin'), 'blocked')
  assert.deepEqual(await f.sent(), { calls: [], processes: 0 })
  assert.partialDeepStrictEqual(await f.get('admin', 'connection.test', { connection: 'store' }), {
    ready: true,
  })
})

test('an external comparison reports its source, exact amounts and uncertainty, never a model result or a raw row', async (t) => {
  const f = await warehouse(t)
  const ask = (actor: 'maya' | 'admin' | 'sam', connection = 'store') =>
    f.call(actor, 'warehouse.compare', { connection })
  for (const who of ['admin', 'sam'] as const) refused(await ask(who), 'forbidden')
  for (const name of ['unbound', 'orders', 'reviewed', 'stopped', 'untested'])
    refused(await ask('maya', name), 'blocked')
  for (const extra of [{ sql }, { currency: 'EUR' }, { timezone: 'UTC' }, { table: 'ORDERS' }])
    refused(
      await f.call('maya', 'warehouse.compare', { connection: 'store', ...extra }),
      'invalid_input',
    )
  assert.equal((await f.sent()).processes, 0)
  const op = operations(new Map()).find((op) => op.name === 'warehouse.compare')
  assert.ok(op && !op.delegation && op.outsideRead && op.effect === 'read')
  const reply = success(await ask('maya'))
  const answer = field(reply, 'result')
  const statement = '88888888-8888-8888-8888-888888888888'
  const now = Temporal.Now.plainDateISO('America/Denver')
  assert.partialDeepStrictEqual(answer, {
    governed: false,
    freshness: 'unknown',
    statement,
    connection: 'connection/store',
    currency: 'USD',
    timezone: 'America/Denver',
    previous: { day: now.subtract({ days: 8 }).toString(), total: '100.0000000000' },
    yesterday: { day: now.subtract({ days: 1 }).toString(), total: '79.9999999999' },
    delta: '-20.0000000001',
    percent: '-20.00',
  })
  const sent = await f.sent()
  assert.equal(sent.processes, 1)
  assert.match(sent.calls.join(' '), /"PROBE_DB"\."PROBE_SCHEMA"\."PROBE_TABLE"/)
  assert.deepEqual(sent.calls.slice(-2), ['SELECT LAST_QUERY_ID()', 'destroy'])
  assert.equal(await f.status(), 'unchecked')
  await f.mode('empty')
  assert.partialDeepStrictEqual(result(await ask('maya')), {
    previous: { total: null },
    delta: null,
    percent: null,
  })
  for (const mode of ['duplicate', 'unconfirmed', 'wrong_role', 'early', 'exit'] as const) {
    await f.mode(mode)
    refused(await ask('maya'), 'unavailable')
  }
  await f.start({ ...settings, probe })
  refused(await ask('maya'), 'blocked')
  const evidence = await f.app.pool.query('select * from warehouse_observation')
  assert.equal(evidence.rowCount, 2)
  assert.ok(
    evidence.rows.some(
      (row) =>
        field(row, 'trace') === id(reply, 'trace') && field(row, 'statement_id') === statement,
    ),
  )
  const audit = (await f.app.pool.query('select * from audit_event')).rows
  const internal = JSON.stringify([f.app.logs, evidence.rows, audit])
  assert.doesNotMatch(internal, /79\.9999|100\.0000|driver secret|scope secret/)
  for (const secret of [...Object.values(settings), ...Object.values(probe), 'FROM "'])
    assert.ok(!JSON.stringify([reply, internal]).includes(secret))
})

test('the host table is three plain upper-case names or the server does not start', () => {
  const configure = (value: unknown) =>
    readers(undefined, JSON.stringify({ demo: { ...settings, probe: value } })).probes
  assert.ok(configure(probe).get('snowflake/demo')?.hasRows)
  assert.equal(configure(undefined).get('snowflake/demo')?.hasRows, undefined)
  for (const value of [
    null,
    'PROBE_TABLE',
    {},
    { ...probe, table: undefined },
    { ...probe, column: 'A' },
    { ...probe, table: 'orders' },
    { ...probe, schema: 'A.B' },
    { ...probe, database: '"A"' },
    { ...probe, table: 'A;DROP TABLE B' },
    { ...probe, table: 'A\n' },
    { ...probe, table: 'A'.repeat(129) },
  ])
    assert.throws(() => configure(value), { message: 'Invalid stored data' })
})

test('a host must give a named reporting timezone before a comparison can be used', () => {
  const configure = (timezone: string) =>
    readers(
      undefined,
      JSON.stringify({
        demo: { ...settings, comparison: { source: probe, timezone, currency: 'USD' } },
      }),
    )
  for (const zone of ['+02:00', 'America/Denvr', '2016-01-01T00:00Z[UTC]'])
    assert.throws(() => configure(zone))
  assert.ok(configure('UTC').probes.get('snowflake/demo')?.comparison)
})

test('one check runs at a time, and a preflight never changes readiness', async () => {
  const identity = Promise.withResolvers<boolean>()
  const read = Promise.withResolvers<boolean>()
  const started: string[] = []
  const shared = warehouseProbe(
    (trace) => (started.push(trace), identity.promise),
    (trace) => (started.push(trace), read.promise),
  )
  assert.ok(shared.hasRows)
  const reading = shared.hasRows('read')
  await assert.rejects(shared.check('test', 'revision'))
  await assert.rejects(shared.hasRows('again'))
  read.resolve(true)
  assert.equal(await reading, true)
  assert.equal(shared.state?.('revision'), 'unchecked')
  const testing = shared.check('test', 'revision')
  await assert.rejects(shared.hasRows('read'))
  identity.resolve(true)
  await testing
  assert.deepEqual(started, ['read', 'test'])

  const broken = warehouseProbe(
    () => Promise.resolve(false),
    () => Promise.reject(new Error('failed')),
  )
  await assert.rejects(async () => broken.hasRows?.('read'))
  assert.equal(broken.state?.('revision'), 'unchecked')
  assert.deepEqual(await broken.check('test', 'revision'), { ready: false }) // Free again.
})

test('only a person can ask for a preflight, never an agent or an outside client', () => {
  const [verify] = operations(new Map()).filter((op) => op.name === 'connection.verify')
  assert.ok(verify)
  assert.equal(verify.delegation, undefined)
  assert.equal(verify.effect, 'read')
})
