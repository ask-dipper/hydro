import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { openRunner, type WarehouseOptions } from '../src/session.ts'
import { fails, IDENTITY, options, secret } from './fake.ts'
import { CopyRefused, recordCopiesIn, type Snapshot, type SourceRecord } from './record-copy.ts'
import { type Faults, recordWarehouse } from './record-model.ts'
import { proveRecordCopy, RecordCopyProofFailed } from './record-proof.ts'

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

const model = (faults: Faults = {}) => {
  const warehouse = recordWarehouse(identity, faults)
  return {
    ...warehouse,
    prove: (changes: Partial<WarehouseOptions> = {}) =>
      proveRecordCopy({ ...login, ...changes }, 'DIPPER_DEV', warehouse.load),
  }
}
type Model = ReturnType<typeof model>
const drops = (warehouse: Model) =>
  warehouse.sent().filter((sql) => /\b(DROP|TRUNCATE)\b/.test(sql))

/** Expects a failure that names the schema and says truthfully whether it is gone. */
async function failsAt(
  { prove }: Model,
  step: string | undefined,
  {
    schemaRemoved = true,
    signedOut = true,
    ...changes
  }: Partial<WarehouseOptions & { schemaRemoved: boolean; signedOut: boolean }> = {},
) {
  await assert.rejects(prove(changes), (error) => {
    assert.ok(error instanceof RecordCopyProofFailed, String(error))
    assert.deepEqual(
      [error.step, error.schemaRemoved, error.signedOut],
      [step, schemaRemoved, signedOut],
      String(error.cause),
    )
    assert.match(error.schema, /^DIPPER_TEST_[\dA-F]{32}$/)
    assert.equal(error.message.includes('needs a person'), !schemaRemoved)
    assert.ok(!`${error.stack} ${String(error.cause)}`.includes(secret))
    return true
  })
}

test('an erased record never returns, and the schema is removed', async () => {
  const warehouse = model()
  const { schema, passed, ...report } = await warehouse.prove()
  assert.deepEqual(report, {
    ready: {
      first: { count: 2, sum: '120' },
      afterErase: 'unavailable',
      afterCleanCopy: { count: 2, sum: '27' },
    },
    publishWaitedForErase: true,
    refused: {
      stagedBeforeErase: 'erased',
      stagedAfterErase: 'erased',
      restoredSource: 'erased',
      lateCleanSnapshot: 'stale',
      revertedRecord: 'older',
    },
    remains: { rows: 0, fences: 1, digests: 0 },
    signedOut: true,
    schemaRemoved: true,
  })
  assert.equal(passed.length, 9)
  assert.deepEqual(warehouse.everCreated, [schema])
  assert.equal(warehouse.schemas.size, 0)
  assert.equal(warehouse.sessions.length, 7)
  assert.ok(warehouse.sessions.every(({ open }) => !open))
})

test('it writes only inside one new schema, which it alone drops', async () => {
  const [first, second] = [model(), model()]
  const names = [(await first.prove()).schema, (await second.prove()).schema]
  assert.notEqual(names[0], names[1])
  const scope = `DIPPER_DEV.${names[0]}`
  const writes = first
    .sent()
    .filter((sql) => !/^(USE|SELECT|WITH|BEGIN TRANSACTION$|COMMIT$|ROLLBACK$)/.test(sql))
  for (const sql of writes) {
    assert.match(sql, /^(CREATE TRANSIENT|INSERT INTO|UPDATE|DELETE FROM|DROP SCHEMA) /)
    assert.ok(sql.includes(scope) && !/REPLACE|IF NOT EXISTS|GRANT/.test(sql))
  }
  assert.deepEqual(drops(first), [`DROP SCHEMA ${scope} RESTRICT`])
})

test('the proof notices when a safeguard is missing', async () => {
  const cases: [string, Faults][] = [
    ['erase during publish', { unlocked: true }],
    ['erase during publish', { ignore: (sql) => sql.includes('.RECORD_ERASURE ') }],
    ['erase during publish', { ignore: (sql) => sql.startsWith('DELETE') }],
    ['erase during publish', { ignore: (sql) => sql.includes('current_copy = NULL') }],
    ['erase during publish', { ignore: (sql) => sql.includes(`copy_state = 'erased'`) }],
    // Without its answer about fences, only the generation could stop the restored source.
    [
      'old snapshot after erase',
      {
        answer: (sql, rows) =>
          sql.startsWith('WITH mine') ? rows.map((row) => row.with(6, '0')) : rows,
      },
    ],
    [
      'never backwards',
      {
        answer: (sql, rows) =>
          sql.startsWith('WITH mine') ? rows.map((row) => row.with(2, '0')) : rows,
      },
    ],
    [
      'never backwards',
      {
        answer: (sql, rows) =>
          sql.startsWith('WITH mine') ? rows.map((row) => row.with(7, '0')) : rows,
      },
    ],
    [
      'checked copy with lineage',
      {
        answer: (sql, rows) =>
          sql.startsWith('SELECT m.copy_id') ? rows.map((row) => row.with(4, '127')) : rows,
      },
    ],
  ]
  for (const [step, faults] of cases) {
    const warehouse = model(faults)
    await failsAt(warehouse, step)
    assert.equal(warehouse.schemas.size, 0)
  }
})

test('a failure, a deadline or a cancellation still cleans up', async () => {
  const staging = (sql: string) => sql.includes('.RECORD_ROW\n')
  const refused = model({ fail: (sql) => (staging(sql) ? '100038' : undefined) })
  await failsAt(refused, 'checked copy with lineage')
  const slow = model({ hang: staging })
  await failsAt(slow, 'checked copy with lineage', { deadlineMs: 200 })
  assert.ok(!slow.sent().includes('ROLLBACK')) // It could overtake the write that went unanswered.
  const controller = new AbortController()
  const cancelled = model({
    answer: (sql, rows) => {
      if (sql.startsWith('DELETE')) controller.abort()
      return rows
    },
  })
  await failsAt(cancelled, 'erase during publish', { signal: controller.signal })
  for (const { schemas } of [refused, slow, cancelled]) assert.equal(schemas.size, 0)
})

test('an unanswered creation leaves the schema to a person, and a refused one does not', async () => {
  const creates = (sql: string) => sql.startsWith('CREATE TRANSIENT SCHEMA')
  // It exists by the time of the cleanup, with the right marker, so it can go.
  await failsAt(model({ hang: creates }), 'setup', { deadlineMs: 50 })
  const unreachable = model({ fail: (sql) => (creates(sql) ? '401002' : undefined) })
  await failsAt(unreachable, 'setup', { schemaRemoved: false })
  assert.deepEqual(drops(unreachable), [])
  const refused = model({ fail: (sql) => (creates(sql) ? '003001' : undefined) })
  await failsAt(refused, 'setup')
  assert.equal(refused.sessions.length, 1) // Nothing to clean up, so no second session.
})

test('it never drops a schema that is not certainly its own and otherwise empty', async () => {
  const changes: ((row: (string | null)[]) => (string | null)[])[] = [
    (row) => row.with(0, 'OTHER_ROLE'),
    (row) => row.with(1, 'another comment'),
    (row) => row.with(1, null),
    (row) => row.with(2, 'NO'),
    (row) => row.with(3, '1'),
  ]
  for (const change of changes) {
    const warehouse = model({
      answer: (sql, rows) => (sql.startsWith('SELECT s.schema_owner') ? rows.map(change) : rows),
    })
    await failsAt(warehouse, undefined, { schemaRemoved: false })
    assert.deepEqual(drops(warehouse), [])
  }
})

test('a drop that fails or leaves the schema behind is reported', async () => {
  const failed = model({ fail: (sql) => (sql.startsWith('DROP') ? '003001' : undefined) })
  await failsAt(failed, undefined, { schemaRemoved: false })
  const left = model({
    answer: (sql, rows) => (sql.includes('.SCHEMATA WHERE') ? [['1']] : rows),
  })
  await failsAt(left, undefined, { schemaRemoved: false })
})

test('one unconfirmed sign-out fails the proof', async () => {
  // The interrupted erase, the last reader and the cleanup.
  for (const stuck of [1, 6, 7])
    await failsAt(model({ confirm: (session) => session !== stuck }), undefined, {
      signedOut: false,
    })
})

test('it runs only with test names and the exact session', async () => {
  const load = () => assert.fail('loaded')
  for (const change of [{ user: 'DIPPER' }, { role: 'SYSADMIN' }, { compute: 'PROD_DEV' }])
    await fails(proveRecordCopy({ ...login, ...change }, 'DIPPER_DEV', load), 'invalid_request')
  for (const database of ['ANALYTICS', 'DEV"', 'PROD_TEST'])
    await fails(proveRecordCopy(login, database, load), 'invalid_request')

  const wrong = recordWarehouse(identity.with(2, 'OTHER_DEV_ROLE'))
  await assert.rejects(proveRecordCopy(login, 'DIPPER_DEV', wrong.load), RecordCopyProofFailed)
  assert.deepEqual(wrong.everCreated, [])
})

test('a snapshot that is not valid is refused before anything is sent', async () => {
  const warehouse = model()
  const runner = await openRunner(login, warehouse.load, 'DIPPER_DEV')
  const copies = recordCopiesIn(`DIPPER_DEV.DIPPER_TEST_${'A'.repeat(32)}`)
  const record: SourceRecord = {
    id: randomUUID(),
    version: 1,
    amount: 5,
    state: 'ready',
    revision: 'a1'.repeat(20),
  }
  const snapshot = (changes: Partial<Snapshot>): Snapshot => ({
    run: randomUUID(),
    generation: 1,
    observedAt: '2026-03-04T08:00:00.000Z',
    records: [record],
    ...changes,
  })
  const refuses = (promise: Promise<unknown>, code: string) =>
    assert.rejects(promise, (error) => error instanceof CopyRefused && error.code === code)
  const before = warehouse.sent().length
  const invalid: Partial<Snapshot>[] = [
    { generation: 0 },
    { observedAt: '2026-03-04' },
    { records: [record, record] },
    { records: [{ ...record, revision: 'a1b2c3d' }] },
    { records: [{ ...record, amount: 0.5 }] },
    { records: [{ ...record, version: 0 }] },
  ]
  for (const changes of invalid) await refuses(copies.stage(runner, snapshot(changes)), 'invalid')
  assert.equal(warehouse.sent().length, before)

  const good = snapshot({})
  const id = await copies.stage(runner, good)
  assert.equal(await copies.stage(runner, good), id)
  await refuses(copies.stage(runner, { ...good, generation: 2 }), 'conflict')
  await copies.publish(runner, id)
  const altered = { ...record, revision: 'f9'.repeat(32) }
  await refuses(copies.stage(runner, snapshot({ generation: 2, records: [altered] })), 'older')
  const fresh = await copies.stage(runner, snapshot({ generation: 2 }))
  warehouse.state.rows = warehouse.state.rows.filter((r) => r.copy !== fresh)
  await refuses(copies.publish(runner, fresh), 'incomplete')
  assert.equal((await copies.summary(runner))?.copy, id)
  assert.throws(() => recordCopiesIn('DIPPER_DEV.PUBLIC'))
  await runner.close()
})
