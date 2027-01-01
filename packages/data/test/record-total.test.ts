import assert from 'node:assert/strict'
import { test } from 'node:test'
import { recordTotal, type RecordSource } from '../src/record-total.ts'
import type { WarehouseOptions } from '../src/session.ts'
import { failure, fails, fake, options, secret } from './fake.ts'

const source: RecordSource = { database: 'DIPPER_DEV', schema: `DIPPER_TEST_${'0A'.repeat(16)}` }
const publication = '7b0f4a0e-3c57-4f0e-9a53-0a4f1f6f2f11'
const snapshot = '0c1d2e3f-3c57-4f0e-9a53-0a4f1f6f2f22'
const observed = '2026-03-04T08:01:00.000Z'
const revision = 'ab'.repeat(20)
const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

type Row = unknown[]
type Item = [version: number, amount: number, state: 'draft' | 'ready']
const ITEMS: Item[] = [
  [1, 1250, 'ready'],
  [3, 999, 'draft'],
  [2, -50, 'ready'],
]
/** What Snowflake answers for a sound copy of these records. */
function copyOf(items: Item[]): Row[] {
  const ready = items.filter(([, , state]) => state === 'ready')
  const sum = ready.reduce((total, [, amount]) => total + BigInt(amount), 0n)
  const generation = items.reduce((total, [version]) => total + version, 0)
  return items.map(([version, amount, state], at) => [
    ...[publication, snapshot, String(generation), observed, String(items.length), '0'],
    ...[String(ready.length), ready.length ? String(sum) : null],
    ...[id(at + 1), String(version), revision, String(amount), state],
  ])
}
const good = copyOf(ITEMS)
const types = ['text', 'text', 'fixed', 'text', 'fixed', 'fixed', 'fixed', 'text']
types.push('text', 'fixed', 'text', 'text', 'text')
const answering = (rows: Row[] = good, confirm = true) =>
  fake({ answer: { columns: types.map((type) => ['C', type]), rows }, confirm })
/** Changes one column in every row, so the rows still agree with each other. */
const everywhere = (at: number, value: unknown) => good.map((row) => row.with(at, value))
/** Changes one column in one row. */
const only = (row: number, at: number, value: unknown) =>
  good.map((cells, index) => (index === row ? cells.with(at, value) : cells))

const run = (warehouse: ReturnType<typeof fake>, changes: Partial<WarehouseOptions> = {}) =>
  recordTotal({ ...options, ...changes }, source, warehouse.load)
/** Expects no answer, one read and a sign-out. */
async function refuses(rows: Row[], label: string) {
  const warehouse = answering(rows)
  await assert.doesNotReject(fails(run(warehouse), 'query_failed'), label)
  assert.equal(warehouse.executed.length, 3)
  assert.deepEqual(warehouse.calls, ['destroy'])
}

test('a total comes with every record behind it, from one statement and a sign-out', async () => {
  const warehouse = answering()
  assert.deepEqual(await run(warehouse), {
    publication,
    snapshot,
    generation: 6,
    observed_at: observed,
    rows: 3,
    count: 2,
    sum: '1200',
    lineage: [
      { record: id(1), version: 1, revision, amount: 1250, matched: true },
      { record: id(2), version: 3, revision, amount: 999, matched: false },
      { record: id(3), version: 2, revision, amount: -50, matched: true },
    ],
  })
  assert.deepEqual(warehouse.calls, ['destroy'])

  const [read, ...others] = warehouse.executed.slice(2) // After the session's own checks.
  assert.deepEqual(others, [])
  assert.deepEqual(read?.binds, [])
  assert.equal(read?.parameters['ROWS_PER_RESULTSET'], 1001)
  assert.equal(read?.parameters['MULTI_STATEMENT_COUNT'], 1)
  const sql = read?.sqlText ?? ''
  assert.match(sql, /^SELECT /)
  const tables = [...sql.matchAll(/(?:FROM|JOIN) (\S+)/g)].map(([, table]) => table)
  assert.deepEqual(
    tables,
    ['COPY_CONTROL', 'RECORD_COPY', 'RECORD_ROW', 'RECORD_ERASURE'].map(
      (table) => `${source.database}.${source.schema}.${table}`,
    ),
  )
  // A fake cannot filter, so these only pin the conditions. A live run has to prove them.
  assert.match(sql, /m\.copy_id = c\.current_copy\s+AND m\.generation = c\.generation/)
  assert.match(sql, /AND m\.copy_state = 'published'/)
})

test('no matching record is a null sum, and a zero sum is not', async () => {
  const none = await run(answering(copyOf([[1, 5, 'draft']])))
  assert.deepEqual([none.rows, none.count, none.sum], [1, 0, null])
  const zero = await run(answering(copyOf([[1, 0, 'ready']])))
  assert.deepEqual([zero.rows, zero.count, zero.sum], [1, 1, '0'])
})

test('sums stay exact past the largest safe integer', async () => {
  const largest = Number.MAX_SAFE_INTEGER
  const items: Item[] = [
    [1, largest, 'ready'],
    [1, largest, 'ready'],
    [1, largest, 'ready'],
  ]
  assert.equal((await run(answering(copyOf(items)))).sum, '27021597764222973')
  assert.equal(
    (await run(answering(copyOf(items.map(([v, a, s]) => [v, -a, s]))))).sum,
    '-27021597764222973',
  )
  const rounded = copyOf(items).map((row) => row.with(7, '27021597764222972'))
  await refuses(rounded, 'a sum that lost precision')
})

test('a thousand records are read, and one more is refused', async () => {
  const items = (length: number) => Array.from({ length }, (): Item => [2_147_483_647, 1, 'ready'])
  const full = await run(answering(copyOf(items(1000))))
  assert.deepEqual([full.rows, full.sum, full.generation], [1000, '1000', 2_147_483_647_000])
  const over = answering(copyOf(items(1001)))
  await fails(run(over), 'result_too_large')
  assert.deepEqual(over.calls, ['destroy'])
})

test('no current copy, or an empty one, gives no answer', () => refuses([], 'no rows'))

test('a copy that disagrees with its own rows gives no answer', async () => {
  const cases: [string, Row[]][] = [
    ['a missing record', good.slice(0, 2)],
    ['fewer records declared', everywhere(4, '2')],
    ['an erased record', everywhere(5, '1')],
    ['a wrong count', everywhere(6, '3')],
    ['a wrong sum', everywhere(7, '1201')],
    ['no sum', everywhere(7, null)],
    ['a zero sum without matches', copyOf([[1, 5, 'draft']]).map((row) => row.with(7, '0'))],
    ['a generation ahead of the versions', everywhere(2, '7')],
    ['a generation behind the versions', everywhere(2, '5')],
    ['records out of order', [1, 0, 2].flatMap((at) => good.slice(at, at + 1))],
    ['a record twice', only(1, 8, id(1))],
  ]
  // Each row must describe the same copy.
  const others = [snapshot, publication, '7', '2026-03-04T08:02:00.000Z', '4', '1', '1', '1']
  others.forEach((value, at) => cases.push([`column ${at} differs in one row`, only(2, at, value)]))
  for (const [label, rows] of cases) await refuses(rows, label)
})

test('a malformed value gives no answer and is not repeated', async () => {
  const ids = [null, true, '', secret, publication.toUpperCase(), `${publication}\n`]
  const integers = [null, true, '', '1.0', '1e0', '+1', '01', '-0', ' 1', secret]
  const shared: [at: number, values: unknown[]][] = [
    [0, ids],
    [1, ids],
    [2, [...integers, '0', '-6', '9007199254740992']],
    [3, [null, '', secret, '2026-03-04', observed.replace('.000Z', 'Z'), `${observed} `]],
    [3, [observed.replace('Z', '+00:00'), '2026-02-30T08:01:00.000Z']],
    [4, integers],
    [5, integers],
    [6, integers],
    [7, [true, '', '1200.0', '1.2e3', '+1200', '01200', secret]],
  ]
  for (const [at, values] of shared)
    for (const value of values) await refuses(everywhere(at, value), `column ${at}: ${value}`)

  const own: [at: number, values: unknown[]][] = [
    [8, [null, '', secret, id(1).toUpperCase().replace('4000', 'A000'), `${id(1)}\n`]],
    [9, integers],
    [10, [null, '', secret, 'AB'.repeat(20), 'ab'.repeat(19), 'ab'.repeat(31), `${revision}\n`]],
    [11, integers],
    [12, [null, true, '', 'READY', 'staged', secret]],
  ]
  for (const [at, values] of own)
    for (const value of values) await refuses(only(0, at, value), `column ${at}: ${value}`)
})

test('values out of range are refused even when the totals agree', async () => {
  const cases: [string, Item[]][] = [
    [
      'version zero',
      [
        [0, 1, 'ready'],
        [1, 1, 'ready'],
      ],
    ],
    [
      'a negative version',
      [
        [-1, 1, 'ready'],
        [2, 1, 'ready'],
      ],
    ],
    ['a version past a Postgres integer', [[2_147_483_648, 1, 'ready']]],
    ['an unsafe amount', [[1, 2 ** 53, 'ready']]],
    ['an unsafe negative amount', [[1, -(2 ** 53), 'ready']]],
    ['an unsafe amount that does not count', [[1, 2 ** 53, 'draft']]],
  ]
  for (const [label, items] of cases) await refuses(copyOf(items), label)
})

test('a full 64-character revision survives the warehouse read', async () => {
  const revision = 'ab'.repeat(32)
  const total = await run(answering(only(1, 10, revision)))
  assert.equal(total.lineage[1]?.revision, revision)
  for (const value of [revision.slice(1), revision + '0'])
    await refuses(only(1, 10, value), 'wrong length')
})

test('a result with other columns is refused', async () => {
  const narrow = fake({ answer: { columns: [['C', 'text']], rows: [[publication]] } })
  await fails(run(narrow), 'query_failed')
  const wide = fake({
    answer: {
      columns: [...types, 'text'].map((type) => ['C', type]),
      rows: good.map((row) => [...row, secret]),
    },
  })
  await fails(run(wide), 'query_failed')
})

test('any other source is refused before the driver loads', async () => {
  const load = () => assert.fail('loaded')
  const databases: unknown[] = ['', 'SHOPS', 'dipper_dev', 'LATEST', 'DEVICE', 'PROD_TEST']
  databases.push('TEST_ADMIN', 'A.DEV', '"DEV"', 'DEV X', 'DEV;', 'DEV$', '1_DEV', 'DEV\n')
  databases.push(`DEV_${'A'.repeat(252)}`, ['DEV'], undefined, null)
  const schemas: unknown[] = ['', 'RAW', source.schema.toLowerCase(), source.schema.slice(0, -1)]
  schemas.push(`${source.schema}0`, `${source.schema}\n`, `X.${source.schema}`, [source.schema])
  schemas.push(`DIPPER_TEST_${'G'.repeat(32)}`, `DIPPER_PROOF_${'A'.repeat(32)}`, undefined)
  const bad = [
    ...databases.map((database) => Object.assign({ ...source }, { database })),
    ...schemas.map((schema) => Object.assign({ ...source }, { schema })),
  ]
  for (const given of bad) await fails(recordTotal(options, given, load), 'invalid_request')
  await fails(recordTotal({ ...options, host: secret }, source, load), 'invalid_request')
  for (const database of ['TEST', 'DEV', 'MY_DEVELOPMENT_1', 'TEST_SHOPS'])
    await recordTotal(options, { ...source, database }, answering().load)
})

test('a failed, late or cancelled read gives no answer and signs out', async () => {
  const broken = fake({ answer: { error: failure('002003') } })
  await fails(run(broken), 'query_failed', '002003')
  assert.deepEqual(broken.calls, ['destroy'])

  const late = fake({ answer: { hang: true } })
  await fails(run(late, { deadlineMs: 50 }), 'deadline')
  assert.deepEqual(late.calls, ['cancel', 'destroy'])

  const controller = new AbortController()
  const cancelled = fake({ answer: { hang: true } })
  const running = fails(run(cancelled, { signal: controller.signal }), 'cancelled')
  while (cancelled.executed.length < 3) await new Promise(setImmediate)
  controller.abort(new Error(secret))
  await running
  assert.deepEqual(cancelled.calls, ['cancel', 'destroy'])
})

test('a cancellation during the sign-out still gives no answer', async () => {
  const controller = new AbortController()
  const warehouse = answering()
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
  await fails(recordTotal({ ...options, signal: controller.signal }, source, load), 'cancelled')
  assert.deepEqual(warehouse.calls, ['destroy'])
})

test('an unconfirmed sign-out withholds a finished answer', async (t) => {
  const warehouse = answering(good, false)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const running = fails(run(warehouse), 'unavailable')
  while (!warehouse.calls.includes('destroy')) await new Promise(setImmediate)
  t.mock.timers.tick(3_000)
  await running
})
