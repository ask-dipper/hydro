import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Driver } from '../src/driver.ts'
import { type WarehouseOptions } from '../src/session.ts'
import { summary } from '../src/summary.ts'
import { type Answer, failure, fails, fake, IDENTITY, options, secret } from './fake.ts'
import { proveSummary, SummaryProofFailed } from './prove-summary.ts'

const login: WarehouseOptions = {
  ...options,
  user: 'DIPPER_TEST',
  role: 'DIPPER_DEV_ROLE',
  compute: 'SANDBOX',
}
const identity = IDENTITY.with(2, 'DIPPER_DEV_ROLE')
  .with(3, 'SANDBOX')
  .with(5, 'DIPPER_TEST')
  .with(6, 'DIPPER_DEV')
const statement = '01b2c3d4-0000-1a2b-0000-00012345abcd'

interface Stored {
  shop: string
  id: string
  processed: string
  cancelled: string | null
  currency: string
  test: boolean | null
  amount: string | null
}
const units = (amount: string) => {
  const [whole = '', fraction = ''] = amount.split('.')
  return BigInt(whole + fraction.padEnd(10, '0'))
}
const decimal = (sum: bigint) =>
  String(sum)
    .padStart(11, '0')
    .replace(/(.{10})$/, '.$1')

interface Faults {
  /** Replaces the answer to a statement. */
  answer?: (sql: string) => Answer | undefined
  /** Changes the summary's row. */
  row?: (row: (string | null)[]) => (string | null)[]
  /** The ID the driver reports for the read. */
  id?: string
  /** The number of the session whose sign-out fails. */
  stuck?: number
}

/** A Snowflake that knows only the proof's statements, and answers the read by the summary's rules. */
function model(faults: Faults = {}) {
  const schemas = new Map<string, string>()
  const tables = new Map<string, Stored[]>()
  const text = (...cells: (string | null)[]): Answer => ({
    columns: cells.map(() => ['C', 'text']),
    rows: [cells],
  })
  const answer = (sql: string): Answer => {
    const injected = faults.answer?.(sql)
    if (injected) return injected
    const binds = warehouse.executed.at(-1)?.binds ?? []
    const created = /^CREATE TRANSIENT SCHEMA "DIPPER_DEV"\."(\w+)" COMMENT = '(\w+)'$/.exec(sql)
    if (created?.[1] && created[2]) schemas.set(created[1], created[2])
    if (sql.startsWith('CREATE')) return text('done')
    if (sql.startsWith('INSERT')) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the proof wrote this JSON
      const orders = JSON.parse(String(binds[0])) as Stored[]
      tables.set(/^INSERT INTO (\S+)/.exec(sql)?.[1] ?? '', orders)
      return text(String(orders.length))
    }
    if (sql.startsWith('SELECT s.schema_owner')) {
      const [marker] = schemas.values()
      return marker ? text('DIPPER_DEV_ROLE', marker, 'YES', '0') : { ...text('C'), rows: [] }
    }
    if (sql.startsWith('DROP')) schemas.delete(/"(\w+)" RESTRICT$/.exec(sql)?.[1] ?? '')
    if (sql.startsWith('DROP')) return text('done')
    if (sql.startsWith('SELECT COUNT(*)')) return text(String(schemas.size))
    if (sql === 'SELECT LAST_QUERY_ID()') return text(statement)
    if (sql.startsWith('WITH')) return text(...(faults.row ?? ((row) => row))(total(sql, binds)))
    throw new Error(`The model does not know this statement: ${sql}`)
  }
  const total = (sql: string, binds: unknown[]) => {
    const name = /FROM ("DIPPER_DEV"\."DIPPER_TEST_\w+"\."\w+") o/.exec(sql)?.[1] ?? ''
    const stored = tables.get(name) ?? []
    const [from = 0n, until = 0n, start = 0n, end = 0n] = binds
      .slice(5, 9)
      .map((time) => BigInt(Date.parse(String(time))) * 1_000_000n)
    const within = (order: Stored, a: bigint, b: bigint) =>
      BigInt(order.processed) >= a && BigInt(order.processed) < b
    const scoped = stored.filter((o) => within(o, from, until) || within(o, start, end))
    const counted = scoped.filter((o) => o.test === false && o.cancelled === null)
    const sum = (a: bigint, b: bigint) => {
      const day = counted.filter((o) => within(o, a, b))
      return day.length ? decimal(day.reduce((all, o) => all + units(o.amount ?? ''), 0n)) : null
    }
    return [
      name.endsWith('"APPROXIMATE"') ? '7' : '8',
      tables.has(name) ? '1' : '0',
      String(scoped.filter((o) => o.test === null).length),
      String(scoped.length - new Set(scoped.map((o) => `${o.shop} ${o.id}`)).size),
      String(counted.filter((o) => o.currency !== 'USD').length),
      sum(from, until),
      sum(start, end),
      new Date().toISOString(),
    ]
  }
  const warehouse = fake({ identity, answer })
  let sessions = 0
  const load = async (): Promise<Driver> => {
    const driver = await warehouse.load()
    return {
      createConnection(settings) {
        const open = driver.createConnection(settings)
        const number = ++sessions
        return {
          ...open,
          destroy: (callback) =>
            open.destroy((error) => callback(number === faults.stuck ? failure(1) : error)),
          execute: (request) =>
            open.execute({
              ...request,
              complete: (error, done) =>
                request.complete(
                  error,
                  Object.assign(done, {
                    getQueryId: () =>
                      request.sqlText.startsWith('WITH') ? (faults.id ?? statement) : 'another',
                  }),
                ),
            }),
        }
      },
    }
  }
  return {
    schemas,
    calls: warehouse.calls,
    sent: () => warehouse.executed.map(({ sqlText }) => sqlText),
    prove: (changes: Partial<WarehouseOptions> = {}) =>
      proveSummary({ ...login, ...changes }, 'DIPPER_DEV', load),
  }
}

/** Expects a failure that names the schema and says truthfully whether it is gone. */
async function failsAt(
  { prove }: ReturnType<typeof model>,
  step: string | undefined,
  {
    schemaRemoved = true,
    signedOut = true,
    ...changes
  }: Partial<WarehouseOptions & { schemaRemoved: boolean; signedOut: boolean }> = {},
) {
  await assert.rejects(prove(changes), (error) => {
    assert.ok(error instanceof SummaryProofFailed)
    assert.deepEqual(
      [error.step, error.schemaRemoved, error.signedOut],
      [step, schemaRemoved, signedOut],
    )
    assert.match(error.schema, /^DIPPER_TEST_[\dA-F]{32}$/)
    assert.ok(error.message.includes(error.schema))
    assert.equal(error.message.includes('needs a person'), !schemaRemoved)
    assert.ok(!`${error.stack} ${String(error.cause)}`.includes(secret))
    return true
  })
}
const drops = (warehouse: ReturnType<typeof model>) =>
  warehouse.sent().filter((sql) => /\b(DROP|TRUNCATE|DELETE)\b/.test(sql))

test('every case passes with the read unchanged, and the schema is removed', async () => {
  const warehouse = model()
  const report = await warehouse.prove()
  assert.equal(report.passed.length, 8)
  assert.equal(report.schemaRemoved, true)
  assert.equal(warehouse.schemas.size, 0)
  assert.equal(warehouse.calls.filter((call) => call === 'destroy').length, 10)

  // What the summary sends for the same table when nothing is watching.
  const plain = fake({ identity })
  const day = (daysAgo: number) =>
    new Date((Math.floor(Date.now() / 864e5) - daysAgo) * 864e5).toISOString()
  const table = { database: 'DIPPER_DEV', schema: report.schema, table: 'EDGES' }
  const window = {
    previous: { start: day(8), end: day(7) },
    yesterday: { start: day(1), end: day(0) },
    currency: 'USD',
  }
  await summary(login, table, window, plain.load).catch(() => undefined)
  const reads = warehouse.sent().filter((sql) => sql.startsWith('WITH'))
  assert.equal(reads.length, 8)
  assert.equal(reads[0], plain.executed.at(-1)?.sqlText)
})

test('it writes only inside one new schema, which it alone drops', async () => {
  const [first, second] = [model(), model()]
  const names = [(await first.prove()).schema, (await second.prove()).schema]
  assert.notEqual(names[0], names[1])
  const scope = `"DIPPER_DEV"."${names[0]}"`
  const writes = first.sent().filter((sql) => !/^(USE|SELECT|WITH)\b/.test(sql))
  assert.equal(writes.length, 17) // The schema, seven tables filled, one view and the drop.
  for (const sql of writes) assert.ok(sql.includes(scope) && !/REPLACE|IF NOT EXISTS/.test(sql))
  assert.deepEqual(drops(first), [`DROP SCHEMA ${scope} RESTRICT`])
})

test('a wrong total, a missed refusal or another statement fails, and still cleans up', async () => {
  const cases: [Faults, string][] = [
    [{ row: (row) => row.with(6, '1') }, 'exact amounts at the edges'],
    [{ row: (row) => row.with(3, '0') }, 'duplicate across days'],
    [{ row: (row) => row.with(0, '8') }, 'approximate amounts refused'],
    [{ row: (row) => row.with(1, '1') }, 'view refused'],
    [{ id: statement.replace('01b2', '01b3') }, 'exact amounts at the edges'],
  ]
  for (const [faults, step] of cases) {
    const warehouse = model(faults)
    await failsAt(warehouse, step)
    assert.equal(warehouse.schemas.size, 0)
  }
})

test('a setup that fails, loses orders or runs out of time still cleans up', async () => {
  const insert = (reply: Answer) => ({
    answer: (sql: string) => (sql.startsWith('INSERT') ? reply : undefined),
  })
  await failsAt(model(insert({ error: failure('100038') })), 'setup')
  await failsAt(model(insert({ columns: [['C', 'text']], rows: [['0']] })), 'setup')
  const slow = model(insert({ hang: true }))
  await failsAt(slow, 'setup', { deadlineMs: 200 })
  assert.equal(slow.schemas.size, 0)
  assert.ok(!slow.sent().some((sql) => sql.startsWith('WITH')))
})

test('a cancelled proof still cleans up', async () => {
  const controller = new AbortController()
  const warehouse = model({
    answer: (sql) => {
      if (sql.startsWith('WITH')) controller.abort()
      return undefined
    },
  })
  await failsAt(warehouse, 'exact amounts at the edges', { signal: controller.signal })
  assert.equal(warehouse.schemas.size, 0)
})

test('an unanswered creation leaves the schema to a person, and a refused one does not', async () => {
  const creation = (reply: Answer) =>
    model({ answer: (sql) => (sql.startsWith('CREATE TRANSIENT SCHEMA') ? reply : undefined) })
  await failsAt(creation({ hang: true }), 'setup', { deadlineMs: 50, schemaRemoved: false })
  await failsAt(creation({ error: failure(401002) }), 'setup', { schemaRemoved: false })
  const refused = creation({ error: failure('003001') })
  await failsAt(refused, 'setup')
  assert.equal(refused.calls.length, 1) // Nothing to clean up, so no second session.
})

test('it never drops a schema that is not certainly its own and otherwise empty', async () => {
  const found = [
    ['OTHER_ROLE', undefined, 'YES', '0'],
    ['DIPPER_DEV_ROLE', 'another comment', 'YES', '0'],
    ['DIPPER_DEV_ROLE', null, 'YES', '0'],
    ['DIPPER_DEV_ROLE', undefined, 'NO', '0'],
    ['DIPPER_DEV_ROLE', undefined, 'YES', '1'],
  ]
  for (const row of found) {
    const warehouse = model({
      answer: (sql) => {
        if (!sql.startsWith('SELECT s.schema_owner')) return undefined
        const [marker] = warehouse.schemas.values()
        const cells = row.map((cell) => (cell === undefined ? marker : cell))
        return { columns: cells.map(() => ['C', 'text']), rows: [cells] }
      },
    })
    await failsAt(warehouse, undefined, { schemaRemoved: false })
    assert.deepEqual(drops(warehouse), [])
  }
})

test('a drop that fails or leaves the schema behind is reported', async () => {
  const replies: [string, Answer][] = [
    ['DROP', { error: failure('003001') }],
    ['SELECT COUNT(*)', { columns: [['C', 'text']], rows: [['1']] }],
  ]
  for (const [start, reply] of replies) {
    const warehouse = model({ answer: (sql) => (sql.startsWith(start) ? reply : undefined) })
    await failsAt(warehouse, undefined, { schemaRemoved: false })
  }
})

test('one unconfirmed sign-out fails the proof, even after an expected refusal', async () => {
  await failsAt(model({ stuck: 1 }), undefined, { signedOut: false }) // The setup.
  await failsAt(model({ stuck: 5 }), undefined, { signedOut: false }) // The duplicate.
  await failsAt(model({ stuck: 10 }), undefined, { signedOut: false }) // The cleanup.
})

test('it runs only with test names', async () => {
  const load = () => assert.fail('loaded')
  for (const change of [{ user: 'DIPPER' }, { role: 'SYSADMIN' }, { compute: 'PROD_DEV' }])
    await fails(proveSummary({ ...login, ...change }, 'DIPPER_DEV', load), 'invalid_request')
  for (const database of ['ANALYTICS', 'DEV"', `DEV_${'A'.repeat(125)}`])
    await fails(proveSummary(login, database, load), 'invalid_request')
})
