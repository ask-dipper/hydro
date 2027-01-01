import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Pool, transaction, type Tx } from '@dipper/kernel'
import { postgres } from '../../../test/support/postgres.ts'
import {
  current,
  find,
  migratePublications,
  plan,
  publish,
  PublicationError,
  type Load,
  type Order,
  type Plan,
  type PlanRequest,
  type PublicationCode,
} from '../src/index.ts'

let db: Awaited<ReturnType<typeof postgres>>
let pool: Pool
before(async () => {
  db = await postgres()
  pool = new Pool({ connectionString: db.url })
  await migratePublications(pool)
  // Starting the server again must be safe.
  await migratePublications(pool)
})
after(async () => {
  await pool.end()
  await db.close()
})

const producer = 'a'.repeat(64)
const otherProducer = 'b'.repeat(64)
let datasets = 0
/** Each test has its own dataset, so tests cannot affect each other. */
const request = (from: string, until: string, change: Partial<PlanRequest> = {}): PlanRequest => ({
  dataset: `orders_${++datasets}`,
  account: 'test_shop',
  producer,
  from,
  until,
  timezone: 'America/New_York',
  currency: 'USD',
  ...change,
})
const order = (id: number, processedAt: string, amount = '10.00'): Order => ({
  id: `gid://shopify/Order/${id}`,
  processedAt,
  updatedAt: processedAt,
  cancelledAt: null,
  test: true,
  channel: 'web',
  currentSubtotal: { amount, currency: 'USD' },
})
const load = (rows: Order[], observedAt = '2026-04-01T00:00:00.000Z'): Load => ({
  run: randomUUID(),
  revision: 'c'.repeat(40),
  observedAt,
  rows,
})
const inTx = <T>(work: (tx: Tx) => Promise<T>) => transaction(pool, work)
const planned = (target: PlanRequest) => inTx((tx) => plan(tx, target))
const save = (target: Plan, input: Load) => inTx((tx) => publish(tx, target, input))
const build = async (target: PlanRequest, input: Load) => save(await planned(target), input)
const code = (expected: PublicationCode) => ({ name: 'PublicationError', code: expected })
const codeOf = (error: unknown) => (error instanceof PublicationError ? error.code : error)

async function snapshot(publication: string) {
  const days = await pool.query<{ day: string; source: string; orders: number }>(
    'select day::text, source, orders from publication_day where publication = $1 order by day',
    [publication],
  )
  const orders = await pool.query<{ id: string; day: string; subtotal: string }>(
    `select replace(id, 'gid://shopify/Order/', '') as id, day::text, trim_scale(subtotal)::text subtotal
     from publication_order where publication = $1 order by id`,
    [publication],
  )
  return {
    days: days.rows,
    orders: orders.rows.map((row) => `${row.id} ${row.day} ${row.subtotal}`),
  }
}

test('each version is complete, unchanging and names the source of every day, even empty ones', async () => {
  const both = request('2026-03-02', '2026-03-04')
  const first = await build(
    both,
    load([order(1, '2026-03-02T15:00:00Z', '0.1000000001'), order(2, '2026-03-02T16:00:00Z')]),
  )
  assert.equal(first.replaces, null)
  assert.equal(first.rows, 2)
  const old = await snapshot(first.id)
  assert.deepEqual(old, {
    days: [
      { day: '2026-03-02', source: first.id, orders: 2 },
      { day: '2026-03-03', source: first.id, orders: 0 },
    ],
    orders: ['1 2026-03-02 0.1000000001', '2 2026-03-02 10'],
  })

  const second = await build(
    { ...both, from: '2026-03-03' },
    load([order(3, '2026-03-03T15:00:00Z', '99999999999999999999.9999999999')]),
  )
  assert.equal(second.replaces, first.id)
  assert.deepEqual(await snapshot(second.id), {
    days: [
      { day: '2026-03-02', source: first.id, orders: 2 },
      { day: '2026-03-03', source: second.id, orders: 1 },
    ],
    orders: [
      '1 2026-03-02 0.1000000001',
      '2 2026-03-02 10',
      '3 2026-03-03 99999999999999999999.9999999999',
    ],
  })
  assert.deepEqual(await snapshot(first.id), old)
  assert.deepEqual(await inTx((tx) => current(tx, both.dataset, producer)), second)
  assert.deepEqual(await inTx((tx) => find(tx, first.run)), first)
  assert.equal(await inTx((tx) => find(tx, randomUUID())), undefined)

  for (const table of ['publication', 'publication_day', 'publication_order'])
    for (const change of [`update ${table} set orders = 0`, `delete from ${table}`])
      await assert.rejects(
        pool.query(change.replace('_order set orders', '_order set currency')),
        /never change/,
      )
})

test('a version planned before a correction cannot bring back the old total', async () => {
  const target = request('2026-03-02', '2026-03-03')
  await build(target, load([order(1, '2026-03-02T15:00:00Z', '65')]))
  const backfill = await planned(target)
  const other = await planned({ ...target, from: '2026-03-05', until: '2026-03-06' })
  const corrected = await build(
    target,
    load([order(1, '2026-03-02T15:00:00Z', '75')], '2026-04-01T02:00:00Z'),
  )
  await assert.rejects(
    save(backfill, load([order(1, '2026-03-02T15:00:00Z', '70')], '2026-04-01T03:00:00Z')),
    code('stale'),
  )
  await assert.rejects(save(other, load([], '2026-04-01T03:00:00Z')), code('stale'))
  // Planning again does not make an old reading new.
  await assert.rejects(
    build(target, load([order(1, '2026-03-02T15:00:00Z', '70')], '2026-04-01T01:00:00Z')),
    code('clock'),
  )
  assert.deepEqual(await inTx((tx) => current(tx, target.dataset, producer)), corrected)
})

test('an order that changes day is refused until both days are loaded together', async () => {
  const monday = request('2026-03-02', '2026-03-03')
  const tuesday = { ...monday, from: '2026-03-03', until: '2026-03-04' }
  await build(monday, load([order(1, '2026-03-02T15:00:00Z')]))
  await build(tuesday, load([order(2, '2026-03-03T15:00:00Z')]))
  const before = await inTx((tx) => current(tx, monday.dataset, producer))

  const moved = order(1, '2026-03-03T15:00:00Z')
  const rest = order(2, '2026-03-03T15:00:00Z')
  await assert.rejects(build(tuesday, load([moved, rest])), code('moved'))
  await assert.rejects(build(monday, load([])), code('missing'))
  assert.deepEqual(await inTx((tx) => current(tx, monday.dataset, producer)), before)

  const both = await build({ ...monday, until: tuesday.until }, load([moved, rest]))
  assert.deepEqual((await snapshot(both.id)).orders, ['1 2026-03-03 10', '2 2026-03-03 10'])
})

test('builds racing on separate days cannot both add one order', async () => {
  const monday = request('2026-03-02', '2026-03-03')
  const tuesday = { ...monday, from: '2026-03-03', until: '2026-03-04' }
  const work: [PlanRequest, Load][] = [
    [monday, load([order(1, '2026-03-02T15:00:00Z')])],
    [tuesday, load([order(1, '2026-03-03T15:00:00Z')])],
  ]
  const plans = await Promise.all(work.map(([target]) => planned(target)))
  const raced = await Promise.allSettled(
    work.map(async ([, input], index) => {
      const target = plans[index]
      assert.ok(target)
      return save(target, input)
    }),
  )
  const lost = raced.findIndex((each) => each.status === 'rejected')
  const [refused] = raced.filter((each) => each.status === 'rejected')
  assert.equal(raced.filter((each) => each.status === 'fulfilled').length, 1)
  assert.equal(codeOf(refused?.reason), 'stale')
  // Planning again reaches the check on the whole dataset.
  const again = work[lost]
  assert.ok(again)
  await assert.rejects(build(again[0], again[1]), code('moved'))
})

test('many builds from one plan publish once, and waiting builds see the winner', async () => {
  const target = await planned(request('2026-03-02', '2026-03-03'))
  const raced = await Promise.allSettled(Array.from({ length: 8 }, () => save(target, load([]))))
  assert.equal(raced.filter((each) => each.status === 'fulfilled').length, 1)
  for (const each of raced)
    if (each.status === 'rejected') assert.equal(codeOf(each.reason), 'stale')
  const { rows } = await pool.query('select 1 from publication where dataset = $1', [
    target.dataset,
  ])
  assert.equal(rows.length, 1)
})

test('repeating a run returns its first result, and never lets it publish something else', async () => {
  const target = await planned(request('2026-03-02', '2026-03-03'))
  const input = load([order(1, '2026-03-02T15:00:00Z'), order(2, '2026-03-02T16:00:00Z')])
  const raced = await Promise.all(Array.from({ length: 4 }, () => save(target, input)))
  const [first] = raced
  assert.ok(first)
  for (const each of raced) assert.deepEqual(each, first)

  await build(target, { ...input, run: randomUUID() })
  assert.deepEqual(await save(target, { ...input, rows: input.rows.toReversed() }), first)
  await assert.rejects(save(target, { ...input, rows: [] }), code('conflict'))
  const elsewhere = await planned(request('2026-03-02', '2026-03-03'))
  await assert.rejects(save(elsewhere, input), code('conflict'))
})

test('one run racing under two datasets publishes one of them', async () => {
  const plans = await Promise.all([
    planned(request('2026-03-02', '2026-03-03')),
    planned(request('2026-03-02', '2026-03-03')),
  ])
  const input = load([])
  const raced = await Promise.allSettled(plans.map((target) => save(target, input)))
  const refused = raced.filter((each) => each.status === 'rejected')
  assert.equal(refused.length, 1)
  assert.equal(codeOf(refused[0]?.reason), 'conflict')
})

test('losing the connection before commit leaves the last good version and its lock free', async () => {
  const target = request('2026-03-02', '2026-03-03')
  const good = await build(target, load([order(1, '2026-03-02T15:00:00Z')]))
  const next = await planned(target)
  const input = load([order(1, '2026-03-02T15:00:00Z', '20')])
  await assert.rejects(
    inTx(async (tx) => {
      await publish(tx, next, input)
      const { rows } = await tx.query<{ id: number }>('select pg_backend_pid() as id')
      // Readers never wait for a build, and never see one that has not committed.
      assert.deepEqual(await inTx((reader) => current(reader, target.dataset, producer)), good)
      await pool.query('select pg_terminate_backend($1, 1000)', [rows[0]?.id])
      await delay(50)
    }),
  )
  assert.deepEqual(await inTx((tx) => current(tx, target.dataset, producer)), good)
  assert.equal(await inTx((tx) => find(tx, input.run)), undefined)
  assert.equal((await save(next, input)).replaces, good.id)
})

test('another producer or account starts empty, and an earlier one never returns', async () => {
  const target = request('2026-03-02', '2026-03-04')
  const rows = [order(1, '2026-03-02T15:00:00Z'), order(2, '2026-03-03T15:00:00Z')]
  await build(target, load(rows))
  const narrow = { ...target, producer: otherProducer, from: '2026-03-03' }
  // The same order may appear on another day, because the rows never mix.
  const changed = await build(narrow, load([order(1, '2026-03-03T15:00:00Z')]))
  assert.deepEqual((await snapshot(changed.id)).orders, ['1 2026-03-03 10'])
  assert.equal((await snapshot(changed.id)).days.length, 1)
  assert.equal(await inTx((tx) => current(tx, target.dataset, producer)), undefined)
  assert.deepEqual(await inTx((tx) => current(tx, target.dataset, otherProducer)), changed)

  const moved = await build({ ...narrow, account: 'other_shop' }, load([]))
  assert.deepEqual((await snapshot(moved.id)).orders, [])
  const back = await build({ ...target, from: '2026-03-03' }, load([]))
  assert.equal((await snapshot(back.id)).days.length, 1)
  for (const change of [{ timezone: 'UTC' }, { currency: 'EUR' }])
    await assert.rejects(build({ ...target, ...change }, load([])), code('contract'))
})

test('a later read containing an older source version cannot replace a correction', async () => {
  const target = request('2026-03-02', '2026-03-03')
  const row = order(1, '2026-03-02T15:00:00Z', '75.50')
  const saved = await build(
    target,
    load([{ ...row, channel: 'pos', updatedAt: '2026-03-03T15:00:00Z' }]),
  )
  await assert.rejects(build(target, load([row], '2026-04-01T01:00:00Z')), code('stale'))
  const current = await pool.query('select channel from publication_order where publication=$1', [
    saved.id,
  ])
  assert.deepEqual(current.rows, [{ channel: 'pos' }])
})

test('days follow the timezone when clocks change', async () => {
  // March 8 has 23 hours in New York and November 1 has 25.
  const spring = request('2026-03-08', '2026-03-09')
  const inside = [order(1, '2026-03-08T05:00:00Z'), order(2, '2026-03-09T03:59:59.999999999Z')]
  const saved = await build(spring, load(inside))
  assert.deepEqual((await snapshot(saved.id)).orders, ['1 2026-03-08 10', '2 2026-03-08 10'])
  for (const time of ['2026-03-08T04:59:59.999Z', '2026-03-09T04:00:00Z'])
    await assert.rejects(build(spring, load([...inside, order(3, time)])), code('outside'))

  const autumn = request('2026-11-01', '2026-11-02')
  const read = '2026-12-01T00:00:00Z'
  const long = [order(1, '2026-11-01T04:00:00Z'), order(2, '2026-11-02T04:59:59Z')]
  assert.equal((await build(autumn, load(long, read))).rows, 2)
  for (const time of ['2026-11-01T03:59:59Z', '2026-11-02T05:00:00Z'])
    await assert.rejects(build(autumn, load([...long, order(3, time)], read)), code('outside'))
})

test('one bad order or field refuses the whole candidate', async () => {
  const target = await planned(request('2026-03-02', '2026-03-03'))
  const good = order(1, '2026-03-02T15:00:00Z')
  const money = (amount: string, currency = 'USD') => ({
    ...order(2, good.processedAt),
    currentSubtotal: { amount, currency },
  })
  const bad: [PublicationCode, Partial<Load>, Partial<Plan>?][] = [
    ['duplicate', { rows: [good, good] }],
    ['not_test', { rows: [good, { ...order(2, good.processedAt), test: false }] }],
    ['currency', { rows: [good, money('1', 'EUR')] }],
    ['input', { rows: [good, money('1.00000000001')] }],
    ['input', { rows: [good, money('1e3')] }],
    ['input', { rows: [good, money('NaN')] }],
    ['input', { rows: [good, order(2, '2026-02-30T15:00:00Z')] }],
    ['input', { rows: [good, { ...good, id: 'gid://shopify/Order/2; drop table x' }] }],
    ['limit', { rows: Array.from({ length: 1001 }, (_, id) => order(id + 1, good.processedAt)) }],
    ['input', { run: 'x' }],
    ['input', { revision: 'main' }],
    ['clock', { observedAt: new Date(Date.now() + 3_600_000).toISOString() }],
    ['interval', { observedAt: '2026-03-02T04:59:59Z' }],
    ['interval', { observedAt: '2026-03-03T04:59:59Z' }],
    ['input', { rows: [{ ...good, channel: 'invalid handle' }] }],
    ['interval', {}, { until: '2026-03-02' }],
    ['interval', {}, { until: '2026-03-17' }],
    ['interval', {}, { until: '2026-02-30' }],
    ['interval', {}, { timezone: 'Mars/Base' }],
    ['input', {}, { dataset: 'public.orders' }],
    ['input', {}, { producer: 'A'.repeat(64) }],
  ]
  for (const [expected, input, change] of bad)
    await assert.rejects(
      save({ ...target, ...change }, { ...load([good]), ...input }),
      code(expected),
    )
  await assert.rejects(planned({ ...target, dataset: 'X' }), code('input'))
  assert.equal(await inTx((tx) => current(tx, target.dataset, producer)), undefined)

  const most = Array.from({ length: 1000 }, (_, id) => order(id + 1, good.processedAt))
  assert.equal((await save(target, load(most))).rows, 1000)
})

test('failures and new database roles reveal no orders', async () => {
  const target = await planned(request('2026-03-02', '2026-03-03'))
  await assert.rejects(
    inTx(async (tx) => {
      await tx.query('set transaction read only')
      await publish(tx, target, load([order(4242, '2026-03-02T15:00:00Z')]))
    }),
    (error: Error) => {
      assert.equal(codeOf(error), 'unavailable')
      assert.equal(error.cause, undefined)
      assert.doesNotMatch(JSON.stringify(error) + String(error.stack), /4242|insert into/i)
      return true
    },
  )
  // A predefined role with no relation to the test, even on a cluster
  // where the platform login cannot create roles.
  for (const table of ['publication', 'publication_day', 'publication_order']) {
    const { rows } = await pool.query<{ allowed: boolean }>(
      `select has_table_privilege('pg_signal_backend', $1, 'select') as allowed`,
      [table],
    )
    assert.equal(rows[0]?.allowed, false)
  }
})
