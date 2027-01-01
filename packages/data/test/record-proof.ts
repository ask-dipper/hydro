import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { type Driver, loadDriver } from '../src/driver.ts'
import { openRunner, type Runner, WarehouseError, type WarehouseOptions } from '../src/session.ts'
import {
  COPY_TABLES,
  CopyRefused,
  type CopyRefusalCode,
  recordCopiesIn,
  type Snapshot,
  type SourceRecord,
} from './record-copy.ts'
import { proofSchema, removeProof } from './disposable.ts'

/** Safe to print. It holds only constants, synthetic totals and the schema's random name. */
export interface RecordCopyReport {
  passed: string[]
  /** The ready records that readers saw. */
  ready: {
    first: { count: number; sum: string }
    /** The first copy held the erased record, so readers had none until a clean one. */
    afterErase: 'unavailable'
    afterCleanCopy: { count: number; sum: string }
  }
  /** Client-side ordering: we asked for the turn before sending COMMIT and got the reply after it. */
  publishWaitedForErase: true
  refused: {
    stagedBeforeErase: 'erased'
    stagedAfterErase: 'erased'
    restoredSource: 'erased'
    lateCleanSnapshot: 'stale'
    revertedRecord: 'older'
  }
  /** What the tables still held about the erased record at the end. */
  remains: { rows: 0; fences: 1; digests: 0 }
  /** Snowflake confirmed the sign-out of every session. */
  signedOut: true
  schema: string
  schemaRemoved: true
}

/** Safe to print, with its cause. Records in it are synthetic. */
export class RecordCopyProofFailed extends Error {
  override name = 'RecordCopyProofFailed'
  /** The step that failed, or undefined if only the cleanup did. */
  readonly step: string | undefined
  readonly schema: string
  /** The schema is gone or was never created. If false, a person must look for it. */
  readonly schemaRemoved: boolean
  readonly signedOut: boolean

  constructor(
    outcome: Pick<RecordCopyProofFailed, 'step' | 'schema' | 'schemaRemoved' | 'signedOut'>,
    options: ErrorOptions,
  ) {
    const { step, schema, schemaRemoved, signedOut } = outcome
    super(
      [
        `The record copy proof failed at: ${step ?? 'cleanup'}`,
        schemaRemoved
          ? `The test schema ${schema} does not exist`
          : `The test schema ${schema} may still exist and needs a person`,
        ...(signedOut ? [] : ['Snowflake did not confirm every sign-out']),
      ].join('. '),
      options,
    )
    this.step = step
    this.schema = schema
    this.schemaRemoved = schemaRemoved
    this.signedOut = signedOut
  }
}

const reasonOf = (result: PromiseSettledResult<unknown>): unknown =>
  result.status === 'rejected' ? result.reason : undefined

/** Counts sign-outs without changing what any session sends. */
function watch(load: () => Promise<Driver>) {
  let opened = 0
  let confirmed = 0
  return {
    signedOut: () => opened === confirmed,
    async load(): Promise<Driver> {
      const driver = await load()
      return {
        createConnection(settings) {
          const open = driver.createConnection(settings)
          opened++
          let ended = false
          return {
            connect: (callback) => open.connect(callback),
            execute: (request) => open.execute(request),
            destroy: (callback) =>
              open.destroy((error) => {
                if (!error && !ended) confirmed++
                ended ||= !error
                callback(error)
              }),
          }
        },
      }
    },
  }
}

/**
 * Proves on Snowflake that a copy of synthetic records cannot revive an erased one, in a new schema
 * that it removes. It calls Snowflake, so an operator runs it and no test may. The role needs CREATE
 * SCHEMA on the test database. `deadlineMs` applies to each session. The proof opens seven.
 * One session ends mid-transaction, and the next write waits until Snowflake releases its lock. That
 * took about five minutes before, so allow the longest deadline.
 */
export const verifyRecordCopy = (
  options: WarehouseOptions,
  database: string,
): Promise<RecordCopyReport> => proveRecordCopy(options, database, loadDriver)

/** `verifyRecordCopy` with a driver that tests can replace. */
export async function proveRecordCopy(
  options: WarehouseOptions,
  database: string,
  load: () => Promise<Driver>,
): Promise<RecordCopyReport> {
  return inCopySchema(options, database, load, scenario)
}

/** A new disposable schema per operator experiment. Only the four proof tables are permitted. */
export async function inCopySchema<T extends object>(
  options: WarehouseOptions,
  database: string,
  load: () => Promise<Driver>,
  exercise: (
    scope: string,
    first: Runner,
    open: () => Promise<Runner>,
    steps: { start(name: string): void; pass(): void },
  ) => Promise<T>,
) {
  const schema = proofSchema(options, database)
  const scope = `${schema.database}.${schema.name}`
  const watched = watch(load)
  const sessions: Runner[] = []
  const open = async () => {
    const runner = await openRunner(options, watched.load, database)
    sessions.push(runner)
    return runner
  }
  const passed: string[] = []
  let step = 'setup'
  /** Nothing was sent, or Snowflake itself refused. An unanswered request may still succeed later. */
  let neverCreated = true

  const prove = async () => {
    const first = await open()
    neverCreated = false
    const sql = `CREATE TRANSIENT SCHEMA ${scope} COMMENT = '${schema.marker}'`
    const [created] = await Promise.allSettled([first.run({ sql, maxRows: 1 })])
    if (created.status === 'rejected') {
      const reason = reasonOf(created)
      neverCreated =
        reason instanceof WarehouseError &&
        reason.code === 'query_failed' &&
        /^00\d{4}$/.test(reason.snowflakeCode ?? '') // Only Snowflake's own answers count.
      throw reason
    }
    return exercise(scope, first, open, {
      start: (name) => (step = name),
      pass: () => passed.push(step),
    })
  }
  const [outcome] = await Promise.allSettled([prove()])
  await Promise.all(sessions.map((session) => session.close()))
  const [cleanup] = await Promise.allSettled([
    neverCreated
      ? Promise.resolve(true)
      : removeProof(options, schema, { tables: COPY_TABLES }, watched.load).then((r) => r.removed),
  ])
  const schemaRemoved = cleanup.status === 'fulfilled' && cleanup.value
  const signedOut = watched.signedOut()
  if (outcome.status === 'rejected' || !schemaRemoved || !signedOut)
    throw new RecordCopyProofFailed(
      {
        step: outcome.status === 'rejected' ? step : undefined,
        schema: schema.name,
        schemaRemoved,
        signedOut,
      },
      { cause: reasonOf(outcome) ?? reasonOf(cleanup) },
    )
  const removed: { signedOut: true; schemaRemoved: true } = { signedOut, schemaRemoved }
  return { passed, ...outcome.value, schema: schema.name, ...removed }
}

const REVISIONS = { first: 'a1'.repeat(20), second: 'b2'.repeat(20) }

/** Stands in for the operational store. A restore brings back everything, even erased records. */
function syntheticSource() {
  let state = { generation: 0, records: new Map<string, SourceRecord>() }
  return {
    save(id: string, amount: number, status: SourceRecord['state'], revision: string) {
      const version = (state.records.get(id)?.version ?? 0) + 1
      state.records.set(id, { id, version, amount, state: status, revision })
    },
    drop: (id: string) => state.records.delete(id),
    snapshot(): Snapshot {
      state.generation++
      return {
        run: randomUUID(),
        generation: state.generation,
        observedAt: `2026-03-04T08:0${state.generation}:00.000Z`,
        records: [...state.records.values()],
      }
    },
    backup: () => structuredClone(state),
    restore: (backup: typeof state) => void (state = structuredClone(backup)),
  }
}

async function scenario(
  scope: string,
  first: Runner,
  open: () => Promise<Runner>,
  steps: { start: (name: string) => void; pass: () => void },
): Promise<Omit<RecordCopyReport, 'passed' | 'signedOut' | 'schema' | 'schemaRemoved'>> {
  const copies = recordCopiesIn(scope)
  const source = syntheticSource()
  const [erased, kept, promoted] = [randomUUID(), randomUUID(), randomUUID()]

  /** Checks both reads against the snapshot, and the totals against numbers written by hand. */
  const expectCopy = async (
    reader: Runner,
    copy: string,
    { generation, observedAt, records }: Snapshot,
    ready: { count: number; sum: string },
  ) => {
    const summary = await copies.summary(reader)
    if (!isDeepStrictEqual(summary, { copy, generation, observedAt, ...ready }))
      throw new Error(`Readers do not see ${ready.count} ready records with a sum of ${ready.sum}`)
    const wanted = records
      .map((record) => ({ ...record, copy, generation, observedAt }))
      .toSorted((a, b) => (a.id < b.id ? -1 : 1))
    if (!isDeepStrictEqual(await copies.lineage(reader), wanted))
      throw new Error('The records do not name what they were copied from')
    return ready
  }
  /** Looks in every copy, not only the one readers see. */
  const expectErased = async (reader: Runner): Promise<RecordCopyReport['remains']> => {
    const remains = { rows: 0, fences: 1, digests: 0 } as const
    if (!isDeepStrictEqual(await copies.remains(reader, erased), remains))
      throw new Error('The erased record is still stored, or its fence is missing')
    return remains
  }
  const expectNoCopy = async (reader: Runner) => {
    await expectErased(reader)
    if ((await copies.summary(reader)) || (await copies.lineage(reader)).length > 0)
      throw new Error('Readers still have a copy that held the erased record')
    return 'unavailable' as const
  }

  await copies.create(first)
  steps.start('checked copy with lineage')
  source.save(erased, 100, 'ready', REVISIONS.first)
  source.save(kept, 20, 'ready', REVISIONS.first)
  source.save(promoted, 7, 'draft', REVISIONS.first)
  const initial = source.snapshot()
  const base = await copies.stage(first, initial)
  await copies.publish(first, base)
  const other = await open()
  const seen = await expectCopy(other, base, initial, { count: 2, sum: '120' })
  steps.pass()

  steps.start('staged copy is not readable')
  source.save(erased, 150, 'ready', REVISIONS.second)
  const old = source.snapshot()
  const staged = await copies.stage(first, old)
  const backup = source.backup()
  await expectCopy(other, base, initial, seen)
  steps.pass()

  // The erase commits, but its answer is lost. The publisher asked before the commit.
  steps.start('erase during publish')
  source.drop(erased)
  const race = overlap(losing(first, 'after'), other)
  const [erasing, publishing] = await Promise.allSettled([
    copies.erase(race.holder, erased).finally(race.held),
    copies.publish(race.waiter, staged).finally(race.asked),
  ])
  expectLostSession(erasing)
  const stagedBeforeErase = expectRefusal(publishing, 'erased')
  if (!race.waited()) throw new Error('The publisher did not wait for the erase to commit')
  const afterErase = await expectNoCopy(other)
  steps.pass()

  steps.start('erase again after a lost answer')
  const second = await open()
  if (await copies.erase(second, erased)) throw new Error('The first erase left no fence')
  await expectNoCopy(other)
  steps.pass()

  steps.start('old snapshot after erase')
  const again = { ...old, run: randomUUID() }
  const stagedAfterErase = await refusal(copies.stage(second, again), 'erased')
  await refusal(copies.stage(second, old), 'erased') // The original run, replayed.
  await expectNoCopy(other)
  steps.pass()

  // The restored source knows nothing of the erase, and its next generation is a new one.
  steps.start('restored source')
  source.restore(backup)
  const restoredSource = await refusal(copies.stage(second, source.snapshot()), 'erased')
  await expectNoCopy(other)
  for (const id of await copies.fences(second)) source.drop(id)
  source.save(promoted, 7, 'ready', REVISIONS.second)
  const clean = source.snapshot()
  const next = await copies.stage(second, clean)
  steps.pass()

  // Everything is written and the pointer has moved, but the session ends without a commit.
  steps.start('restart before commit')
  expectLostSession(await settle(copies.publish(losing(second, 'before'), next)))
  const third = await open()
  await expectNoCopy(third)
  if ((await copies.find(third, clean.run))?.state !== 'staged')
    throw new Error('The staged copy did not survive the restart')
  steps.pass()

  // This time the commit happens and only its answer is lost.
  steps.start('restart after commit')
  expectLostSession(await settle(copies.publish(losing(third, 'after'), next)))
  const last = await open()
  const found = await copies.find(last, clean.run)
  if (found?.id !== next || found.state !== 'published')
    throw new Error('The committed copy cannot be found')
  await copies.publish(last, next)
  const reader = await open()
  const afterCleanCopy = await expectCopy(reader, next, clean, { count: 2, sum: '27' })
  await expectErased(reader)
  steps.pass()

  steps.start('never backwards')
  const late = { ...old, run: randomUUID(), records: clean.records }
  const lateCleanSnapshot = await refusal(copies.stage(last, late), 'stale')
  const reverted = {
    ...source.snapshot(),
    records: initial.records.filter(({ id }) => id !== erased),
  }
  const revertedRecord = await refusal(copies.stage(last, reverted), 'older')
  await expectCopy(reader, next, clean, afterCleanCopy)
  const remains = await expectErased(reader)
  steps.pass()

  return {
    ready: { first: seen, afterErase, afterCleanCopy },
    publishWaitedForErase: true,
    refused: {
      stagedBeforeErase,
      stagedAfterErase,
      restoredSource,
      lateCleanSnapshot,
      revertedRecord,
    },
    remains,
  }
}

const settle = async <T>(promise: Promise<T>) => {
  const [result] = await Promise.allSettled([promise])
  return result
}

function expectRefusal<Code extends CopyRefusalCode>(
  result: PromiseSettledResult<unknown>,
  code: Code,
) {
  if (result.status === 'fulfilled') throw new Error(`A copy was accepted, not refused: ${code}`)
  const reason = reasonOf(result)
  if (!(reason instanceof CopyRefused) || reason.code !== code) throw reason
  return code
}
const refusal = async <Code extends CopyRefusalCode>(promise: Promise<unknown>, code: Code) =>
  expectRefusal(await settle(promise), code)

function expectLostSession(result: PromiseSettledResult<unknown>) {
  if (result.status === 'fulfilled') throw new Error('The interrupted call reported success')
  const reason = reasonOf(result)
  if (!(reason instanceof WarehouseError) || reason.code !== 'closed') throw reason
}

/** Ends the session at the commit, either before Snowflake hears of it or after. */
const losing = (runner: Runner, when: 'before' | 'after'): Runner => ({
  close: runner.close,
  async run(statement) {
    if (statement.sql !== 'COMMIT') return runner.run(statement)
    if (when === 'after') await runner.run(statement)
    await runner.close()
    throw new WarehouseError('closed')
  },
})

/** The waiter asks for the turn while the holder has it, and only then does the holder commit. */
function overlap(holder: Runner, waiter: Runner) {
  const held = Promise.withResolvers<void>()
  const asked = Promise.withResolvers<void>()
  let committing = false
  let waited = false
  const isTurn = (sql: string) => sql.startsWith('UPDATE') && sql.includes('SET turns')
  return {
    held: () => held.resolve(),
    asked: () => asked.resolve(),
    waited: () => waited,
    holder: {
      close: holder.close,
      async run(statement) {
        if (statement.sql === 'COMMIT') {
          await asked.promise
          committing = true
        }
        const result = await holder.run(statement)
        if (isTurn(statement.sql)) held.resolve()
        return result
      },
    } satisfies Runner,
    waiter: {
      close: waiter.close,
      async run(statement) {
        if (!isTurn(statement.sql)) return waiter.run(statement)
        await held.promise
        const early = !committing
        const answer = waiter.run(statement)
        asked.resolve()
        const result = await answer
        waited = early && committing
        return result
      },
    } satisfies Runner,
  }
}
