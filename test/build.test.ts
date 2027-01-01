import assert from 'node:assert/strict'
import { test } from 'node:test'
import { builds, dayRange } from './support/builds.ts'
import { field, id, until } from './support/flow.ts'
import { refused } from './support/headless.ts'
import { order, providerText } from './support/shopify.ts'

type Fixture = Awaited<ReturnType<typeof builds>>
async function total({ app }: Fixture) {
  const result = await app.pool.query<{
    rows: number
    total: string
  }>(`select count(*)::int as rows,sum(subtotal) as total
 from publication_order where publication=(select id from publication order by sequence desc limit 1)`)
  return result.rows[0]
}

test('a CLI load publishes complete local days once, even on a lost reply and a repeated start', async (t) => {
  const f = await builds()
  t.after(f.close)
  const { shop, app } = f
  const range = dayRange(2, 0)
  const first = order(1, range.start, '83.245')
  const last = Temporal.Instant.from(range.end).subtract({ nanoseconds: 1 }).toString()
  shop.orders.push(first, order(2, last, '90123456789012345.004'), order(3, range.end, '500'))
  shop.pageSize = 1
  const input = f.request(range)
  const preview = await f.get('maya', 'dataset.preview', input)
  assert.partialDeepStrictEqual(preview, {
    effect: 'write',
    start: range.start,
    end: range.end,
    intent: {
      action: 'shopify.orders',
      connection: 'connection/orders_source',
      input: {
        from: range.from,
        until: range.until,
        dataset: 'orders',
        timezone: 'America/Denver',
      },
    },
  })
  assert.deepEqual(field(await f.inspect(), 'days'), [])
  refused(await f.call('sam', 'dataset.build', input), 'forbidden')
  refused(await f.call('sam', 'dataset.show', { dataset: 'orders' }), 'forbidden')
  for (const patch of [
    { from: range.until },
    { until: dayRange(0).until },
    { from: dayRange(15).from },
    { from: dayRange(62).from },
    { timezone: 'UTC' },
    { from: '2026-02-30' },
  ])
    refused(await f.call('maya', 'dataset.build', { ...input, ...patch }), 'invalid_input')
  refused(
    await app.cli('maya', [
      'dataset',
      'build',
      '--input',
      JSON.stringify(input),
      '--effect-limit',
      'read',
    ]),
    'effect_limit',
  )
  assert.equal(shop.attempts.length, 0)
  assert.equal((await app.pool.query('select 1 from run')).rowCount, 0)
  const [run, again] = await Promise.all([f.start(range, 'key'), f.start(range, 'key')])
  assert.equal(again, run)
  const done = await f.wait(run, 'succeeded')
  const pub = id(done, 'publication')
  assert.partialDeepStrictEqual(done, {
    owner: 'maya',
    revision: f.revision,
    attempts: 1,
    reason: 'published',
    replaces: null,
    rows: 2,
  })
  assert.deepEqual(
    shop.attempts.map((a) => a.kind),
    ['identity', 'orders', 'orders', 'orders', 'orders'],
  )
  assert.deepEqual(await total(f), { rows: 2, total: '90123456789012428.2490000000' })
  const snapshot = await f.inspect()
  assert.partialDeepStrictEqual(snapshot, {
    publication: pub,
    more: false,
    days: range.days
      .toReversed()
      .map((day) => ({ day, source: pub, stale: false, revision: f.revision, run, rows: 1 })),
  })
  refused(await f.call('sam', 'run.show', { run }), 'forbidden')
  refused(await f.call('maya', 'action.show', { run }), 'forbidden')
  refused(await f.call('maya', 'run.rerun', { run }), 'blocked')
  assert.deepEqual(await f.get('sam', 'run.list'), [])
  assert.partialDeepStrictEqual(await f.get('maya', 'run.list'), [
    { run, action: null, state: 'succeeded' },
  ])
  await f.restart()
  assert.equal(await f.start(range, 'key'), run)
  assert.deepEqual(await f.inspect(), snapshot)
  assert.equal(shop.attempts.length, 5)
  const audit = await f.get('maya', 'audit.list', { run })
  assert.ok(Array.isArray(audit))
  for (const outcome of ['ok', 'reading', 'published', 'repeated'])
    assert.ok(
      audit.some(
        (e) => field(e, 'operation') === 'dataset.build' && field(e, 'outcome') === outcome,
      ),
    )
  assert.equal((await app.pool.query('select 1 from action_record')).rowCount, 0)
  assert.equal((await app.pool.query('select 1 from publication')).rowCount, 1)
  const shown = JSON.stringify([
    app.logs,
    audit,
    done,
    snapshot,
    await f.inbox(),
    await f.get('maya', 'trace', { run }),
  ])
  for (const secret of [
    shop.account.token,
    first.id,
    first.currentSubtotal.amount,
    '90123456789012345',
    providerText,
  ])
    assert.ok(!shown.includes(secret))
})

test('two matching reads still cannot erase an order, change its day alone or publish real orders', async (t) => {
  const f = await builds()
  t.after(f.close)
  const { shop } = f
  const yesterday = dayRange(1),
    other = dayRange(2)
  const row = order(1, yesterday.start, '77.24')
  shop.orders.push(row)
  const first = await f.start(yesterday)
  await f.wait(first, 'succeeded')
  const before = await f.inspect()
  const fail = async (reason: string, range = yesterday) => {
    const run = await f.start(range)
    const result = await f.wait(run, 'failed')
    assert.partialDeepStrictEqual(result, { reason, publication: null, rows: null, attempts: 1 })
    assert.deepEqual(await f.inspect(), before)
    assert.deepEqual(await total(f), { rows: 1, total: '77.2400000000' })
    return result
  }
  shop.development = false
  const count = shop.attempts.length
  await fail('wrong_source')
  assert.deepEqual(
    shop.attempts.slice(count).map((a) => a.kind),
    ['identity'],
  )
  shop.development = true
  row.test = false
  await fail('check_not_test')
  row.test = true
  row.currentSubtotal.currency = 'CAD'
  await fail('check_currency')
  row.currentSubtotal.currency = 'USD'
  shop.next('pass')
  shop.next('error')
  const denied = await fail('source_rejected')
  const diagnostic = JSON.stringify([
    f.app.logs,
    denied,
    await f.get('maya', 'audit.list', { run: id(denied) }),
  ])
  assert.ok(!diagnostic.includes(providerText))
  row.processedAt = other.start
  await fail('check_missing')
  await fail('check_moved', other)
  const correction = await f.start(dayRange(2, 0))
  await f.wait(correction, 'succeeded')
  assert.partialDeepStrictEqual(await f.inspect(), {
    days: [
      { day: yesterday.from, run: correction, rows: 0 },
      { day: other.from, run: correction, rows: 1 },
    ],
  })
  assert.deepEqual(await total(f), { rows: 1, total: '77.2400000000' })
})

test('a moving source or late backfill cannot undo a newer correction', async (t) => {
  const f = await builds()
  t.after(f.close)
  const range = dayRange(1)
  const row = order(1, range.start, '70.00')
  f.shop.orders.push(row)
  const first = await f.start(range)
  await f.wait(first, 'succeeded')
  const before = await f.inspect()
  const changed = await f.pause(range)
  row.currentSubtotal.amount = '71.00'
  f.shop.release()
  assert.partialDeepStrictEqual(await f.wait(changed, 'failed'), { reason: 'source_changed' })
  assert.deepEqual(await f.inspect(), before)

  row.currentSubtotal.amount = '70.00'
  // The backfill's second pass has read the old value but its response has not arrived.
  const stale = await f.pause(dayRange(7, 0), 2)
  row.currentSubtotal.amount = '75.00'
  const correction = await f.start(range)
  await until(
    () => f.show(correction),
    (r) => field(r, 'state') === 'succeeded',
    7000,
  )
  const after = await f.inspect()
  assert.partialDeepStrictEqual(after, { days: [{ run: correction, rows: 1 }] })
  assert.deepEqual(await total(f), { rows: 1, total: '75.0000000000' })
  f.shop.release()
  assert.partialDeepStrictEqual(await f.wait(stale, 'failed'), {
    reason: 'check_stale',
    publication: null,
  })
  assert.deepEqual(await f.inspect(), after)
  assert.deepEqual(await total(f), { rows: 1, total: '75.0000000000' })
})
