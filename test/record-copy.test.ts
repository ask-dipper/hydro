import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Snapshot } from '../packages/data/test/record-copy.ts'
import { publish } from './support/changes.ts'
import { registry } from '../packages/kernel/src/index.ts'
import { operations } from '../packages/work/src/index.ts'
import { direct, field, id, until } from './support/flow.ts'
import { refused, success } from './support/headless.ts'
import { enroll } from './support/mcp.ts'
import { planning } from './support/plans.ts'
import { projection, reporting, tools } from './support/record-copies.ts'
import { settings } from './support/warehouse.ts'

// The warehouse driver is the only substitution. The server, database,
// CLI, private reader process, sign-out check and MCP client are real.
async function reader(f: Awaited<ReturnType<typeof planning>>) {
  const source = await reporting(f)
  const home = f.app.home
  const preload = new URL('./support/intercept-snowflake.ts', import.meta.url)
  preload.searchParams.set('at', home)
  const host = {
    ...settings,
    records: {
      database: 'DIPPER_DEV',
      schema: 'DIPPER_TEST_' + 'A'.repeat(32),
      dataset: 'plans',
    },
  }
  const mode = (name: string) => writeFile(join(home, 'mode'), name)
  const restart = () => source.connect(host, preload.href)
  await mode('rows')
  await restart()
  const publishCopy = async ({ run, generation, observedAt, records }: Snapshot) => {
    const publication = randomUUID()
    const ready = records.filter((row) => row.state === 'ready')
    const sum = ready.length ? String(ready.reduce((n, r) => n + r.amount, 0)) : null
    const rows = records.map((r) => [
      publication,
      run,
      String(generation),
      observedAt,
      String(records.length),
      '0',
      String(ready.length),
      sum,
      r.id,
      String(r.version),
      r.revision,
      String(r.amount),
      r.state,
    ])
    await writeFile(join(home, 'copy'), JSON.stringify(rows))
    return publication
  }
  const hold = async (during: () => Promise<unknown>) => {
    await mode('hold_copy')
    const path = join(home, 'calls')
    await writeFile(path, '')
    const response = f.call('maya', 'record.total', source.request())
    try {
      await until(
        () => readFile(path, 'utf8'),
        (s) => s.includes('RECORD_COPY'),
      )
      await during()
    } finally {
      await mode('rows')
    }
    return response
  }
  return { ...source, publishCopy, restart, hold, host, mode }
}

test('a record copy is one set of authorized versions, even after a restart or another save', async (t) => {
  const f = await planning()
  t.after(f.close)
  const record = await f.create()
  await f.mark(record, 1)
  const draft = await f.create()
  const r = await reader(f)
  await r.denied()
  for (const input of [
    { ...projection, measure: 'region' },
    { ...projection, measure: 'missing' },
    { ...projection, where: { status: 'draft' } },
    { ...projection, where: { region: 'west' } },
  ]) {
    refused(await f.call('maya', 'record.snapshot', input), 'invalid_input')
    refused(await f.call('maya', 'record.total', { ...r.request(), ...input }), 'invalid_input')
  }
  const before = await r.copy()
  const src = { id: record, version: 2, revision: f.revision, amount: 15, state: 'ready' }
  const other = { id: draft, version: 1, revision: f.revision, amount: 15, state: 'draft' }
  assert.deepEqual(
    before.records,
    [src, other].sort((a, b) => (a.id < b.id ? -1 : 1)),
  )
  assert.equal(before.generation, 3)
  const publication = await r.publishCopy(before)
  const expected = {
    ...r.request(),
    governed: false,
    revision: r.write.revision,
    snapshot: before.run,
    generation: 3,
    observed_at: before.observedAt,
    live_generation: 3,
    status: 'current',
    publication,
    rows: 2,
    count: 1,
    sum: '15',
    source: { record, version: 2, revision: f.revision, matched: true },
  }
  const current = success(await f.call('maya', 'record.total', r.request(record)))
  assert.deepEqual(field(current, 'result'), expected)
  const history = await f.get('maya', 'record.history', { record, dataset: 'plans' })
  assert.partialDeepStrictEqual(history, [
    { record, version: 2, decided: true, revision: f.revision },
  ])
  assert.deepEqual(
    (
      await f.app.pool.query(
        'select snapshot,publication,live_generation::int from record_total_evidence where trace=$1',
        [id(current, 'trace')],
      )
    ).rows,
    [{ snapshot: before.run, publication, live_generation: 3 }],
  )
  const stale = await r.hold(() => r.update(record, 2, 25))
  refused(stale, 'stale')
  await r.restart()
  assert.deepEqual(await r.total(record), { ...expected, live_generation: 4, status: 'behind' })
  const next = await r.copy()
  const later = await r.publishCopy(next)
  const none = await r.total(record)
  assert.partialDeepStrictEqual(none, {
    live_generation: 4,
    generation: 4,
    status: 'current',
    snapshot: next.run,
    publication: later,
    rows: 2,
    count: 0,
    sum: null,
    source: { record, version: 3, revision: r.write.revision, matched: false },
  })
  assert.equal(field(await r.total(), 'source'), null)
  const { outside, assertPrivate } = await enroll(f, tools, '2026', [])
  try {
    const remote = await outside.callTool('record_total', r.request(record))
    assert.ok(remote.ok)
    assert.deepEqual(field(remote.value, 'result'), none)
    const fresh = await outside.callTool('record_snapshot', projection)
    assert.ok(fresh.ok)
    assert.partialDeepStrictEqual(field(fresh.value, 'result'), { generation: 4 })
    await assertPrivate()
  } finally {
    await outside.close()
  }
  // Built-in turns have a stricter delivery limit than the CLI. Exercise
  // the registry as the built-in agent, with real records and authority.
  const invoke = registry(f.app.pool, operations(new Map()))
  const actor = { person: 'maya', agent: 'helper', grant: null }
  const small = await invoke(actor, 'record.snapshot', projection)
  assert.ok(small.ok)
  const api = await direct(f, 'maya')
  for (let n = 0; n < 120; n++) {
    const made = await api('operations/record.create', {
      ...r.write,
      fields: { title: 'Draft', discount: 1, region: 'west' },
    })
    assert.equal(field(made, 'ok'), true)
  }
  const large = await invoke(actor, 'record.snapshot', projection)
  assert.partialDeepStrictEqual(large, { ok: false, code: 'snapshot_too_large' })
  const created = await f.app.pool.query('select 1 from record_snapshot where trace=$1', [
    large.trace,
  ])
  assert.equal(created.rowCount, 0)
  const many = await r.copy()
  assert.equal(many.records.length, 122)
  const stored = await f.app.pool.query(
    'select length(versions) as bytes from record_snapshot where trace=$1',
    [many.run],
  )
  assert.deepEqual(stored.rows, [{ bytes: 64 }])
  await r.publishCopy(many)
  assert.partialDeepStrictEqual(await r.total(), {
    rows: 122,
    count: 0,
    sum: null,
    status: 'current',
  })
  const calls = await f.get('admin', 'audit.list', { trace: before.run })
  assert.partialDeepStrictEqual(calls, [
    { target: 'dataset/plans', operation: 'record.snapshot', outcome: 'ok' },
  ])
  const output = f.app.logs + JSON.stringify(calls)
  for (const secret of [
    'Weekend offer',
    'RECORD_COPY',
    settings.user,
    settings.privateKey,
    record,
    draft,
  ])
    assert.ok(!output.includes(secret))
})

test('a self-consistent warehouse answer still needs a matching disclosure and current access', async (t) => {
  const f = await planning()
  t.after(f.close)
  const r = await reader(f)
  refused(await f.call('maya', 'record.snapshot', projection), 'no_records')
  refused(await f.call('maya', 'record.total', r.request()), 'no_records')
  const record = id(
    await f.get('maya', 'record.create', {
      ...r.write,
      fields: { title: 'Secret', discount: 0, region: 'west' },
    }),
    'record',
  )
  await r.mark(record, 1)
  const copy = await r.copy()
  const first = copy.records[0]
  assert.ok(first)
  for (const wrong of [
    { ...copy, run: randomUUID() },
    { ...copy, observedAt: '2024-01-01T00:00:00.000Z' },
    { ...copy, records: [{ ...first, amount: 1 }] },
    { ...copy, records: [{ ...first, revision: '9'.repeat(40) }] },
    { ...copy, records: [{ ...first, id: randomUUID() }] },
    { ...copy, records: [{ ...first, state: 'draft' as const }] },
  ]) {
    await r.publishCopy(wrong)
    refused(await f.call('maya', 'record.total', r.request()), 'unavailable')
  }
  await r.publishCopy(copy)
  await r.mode('unconfirmed')
  refused(await f.call('maya', 'record.total', r.request()), 'unavailable')
  assert.equal((await f.app.pool.query('select * from record_total_evidence')).rowCount, 0)
  await r.mode('rows')
  assert.partialDeepStrictEqual(await r.total(record), { sum: '0', count: 1 })
  const { outside } = await enroll(
    f,
    tools.filter((op) => op !== 'record.history'),
    '2026',
    [],
  )
  try {
    assert.equal((await outside.callTool('record_total', r.request())).ok, false)
    assert.equal((await outside.callTool('record_snapshot', projection)).ok, false)
  } finally {
    await outside.close()
  }
  const hide = {
    kind: 'policy',
    name: 'limited',
    hide: ['dataset/plans.title'],
    except: ['group/admins'],
  }
  refused(await r.hold(() => publish(f, { put: [hide] })), 'forbidden')
  refused(await f.call('maya', 'record.snapshot', projection), 'forbidden')
  refused(await f.call('maya', 'record.total', r.request()), 'forbidden')
  assert.equal((await f.app.pool.query('select * from record_total_evidence')).rowCount, 1)
})
