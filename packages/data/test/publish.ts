import { randomUUID } from 'node:crypto'
import { type Driver, loadDriver } from '../src/driver.ts'
import { type Build, PublicationRefused, publicationsIn, TABLES } from '../src/publication.ts'
import { openRunner, type Runner, WarehouseError, type WarehouseOptions } from '../src/session.ts'
import { proofSchema, removeProof } from './disposable.ts'

/** Safe to print. It holds only constants and synthetic results. */
export interface PublicationReport {
  /** Totals that readers saw, in order. Exact decimals. */
  totals: { first: string; corrected: string; afterCrash: string; afterLostAnswer: string }
  /** Client-side ordering: we asked for the turn before sending COMMIT and got the reply after sending it. */
  backfillWaited: true
  refused: { backfill: 'stale'; repeatedOrder: 'duplicate' }
  /** The publications that committed, which is also how many turns were kept. */
  publications: number
  schemaRemoved: true
}

/**
 * Proves the publication rules on Snowflake with synthetic orders, in a new schema that it removes.
 * It calls Snowflake, so an operator runs it and no test may. The role needs CREATE SCHEMA on the
 * test database. `deadlineMs` applies to each session. The proof opens six.
 * Allow time for Snowflake to release a write lock after sign-out mid-transaction.
 */
export const verifyPublication = (
  options: WarehouseOptions,
  database: string,
): Promise<PublicationReport> => provePublication(options, database, loadDriver)

/** `verifyPublication` with a driver that tests can replace. */
export async function provePublication(
  options: WarehouseOptions,
  database: string,
  load: () => Promise<Driver>,
): Promise<PublicationReport> {
  return inPublicationSchema(options, database, load, scenario)
}

/** One fresh scope for the fixed publication tables, including on failure.
 * Every connection must go through open so cleanup can close them all. */
export async function inPublicationSchema<T extends object>(
  options: WarehouseOptions,
  database: string,
  load: () => Promise<Driver>,
  exercise: (scope: string, first: Runner, open: () => Promise<Runner>) => Promise<T>,
) {
  const schema = proofSchema(options, database)
  const sessions: Runner[] = []
  const open = async () => {
    const runner = await openRunner(options, load, database)
    sessions.push(runner)
    return runner
  }

  const first = await open()
  const [created] = await Promise.allSettled([
    first.run({
      sql: `CREATE TRANSIENT SCHEMA ${schema.database}.${schema.name} COMMENT = '${schema.marker}'`,
      maxRows: 1,
    }),
  ])
  const [outcome] = await Promise.allSettled([
    created.status === 'fulfilled'
      ? exercise(`${schema.database}.${schema.name}`, first, open)
      : Promise.reject(reasonOf(created)),
  ])
  const signedOut = (await Promise.all(sessions.map((session) => session.close()))).every(Boolean)
  // An unanswered request may still create the schema later. A refused one never will.
  const reason = created.status === 'rejected' ? reasonOf(created) : undefined
  const refused =
    reason instanceof WarehouseError &&
    reason.code === 'query_failed' &&
    /^00\d{4}$/.test(reason.snowflakeCode ?? '') // Only Snowflake's own answers count.
  const cleanup = await removeProof(
    options,
    schema,
    { tables: TABLES, neverCreated: refused },
    load,
  ).catch(() => undefined)

  const cause = outcome.status === 'rejected' ? { cause: reasonOf(outcome) } : {}
  if (cleanup?.removed !== true)
    throw new Error(`The test schema ${schema.name} may still exist and needs a person`, cause)
  if (!signedOut || !cleanup.signedOut)
    throw new Error(`Snowflake did not confirm every sign-out for ${schema.name}`, cause)
  if (outcome.status === 'rejected') throw outcome.reason
  return { ...outcome.value, schemaRemoved: true as const }
}

const MONDAY = { from: '2026-03-02', until: '2026-03-03' }
const TUESDAY = { from: '2026-03-03', until: '2026-03-04' }
const order = (id: string, day: string, subtotal: string) => ({
  id: `synthetic-${id}`,
  day,
  subtotal,
  channel: 'web',
})
const monday = (first: string) => [order('1', MONDAY.from, first), order('2', MONDAY.from, '20.00')]

async function scenario(
  scope: string,
  first: Runner,
  open: () => Promise<Runner>,
): Promise<Omit<PublicationReport, 'schemaRemoved'>> {
  const publications = publicationsIn(scope)
  const expectCurrent = async (
    runner: Runner,
    id: string,
    sequence: number,
    { observedAt }: Build,
    orders: number,
    total: string,
  ) => {
    const wanted = { id, sequence, turns: sequence, checkpoint: observedAt, orders, total }
    const seen = await publications.current(runner)
    if (JSON.stringify(seen) !== JSON.stringify(wanted))
      throw new Error(`Readers do not see version ${sequence} with a total of ${total}`)
    return total
  }

  await publications.create(first)
  const initial: Build = {
    run: randomUUID(),
    replaces: null,
    ...MONDAY,
    observedAt: '2026-03-04T08:00:00.000Z',
    orders: monday('50.00'),
  }
  const base = await publications.publish(first, initial)
  const totals = { first: await expectCurrent(first, base, 1, initial, 2, '70.0000000000') }

  // Both start from the same version. The backfill read Monday before the correction did.
  const correction: Build = {
    ...initial,
    run: randomUUID(),
    replaces: base,
    observedAt: '2026-03-04T10:00:00.000Z',
    orders: monday('55.00'),
  }
  const backfill: Build = {
    ...initial,
    run: randomUUID(),
    replaces: base,
    observedAt: '2026-03-04T09:00:00.000Z',
  }
  const [writer, late] = [await open(), await open()]
  const race = overlap(writer, late)
  const [won, lost] = await Promise.allSettled([
    publications.publish(race.holder, correction).finally(race.release),
    publications.publish(race.waiter, backfill),
  ])
  if (won.status === 'rejected') throw won.reason
  expectRefusal(lost, 'stale')
  if (!race.waited()) throw new Error('The backfill did not wait for the correction to commit')

  // This version holds Monday, and the build adds one of Monday's orders to Tuesday.
  const tuesday: Build = {
    run: randomUUID(),
    replaces: won.value,
    ...TUESDAY,
    observedAt: '2026-03-04T11:00:00.000Z',
    orders: [order('3', TUESDAY.from, '10.00')],
  }
  const repeated = [order('1', TUESDAY.from, '55.00')]
  const [twice] = await Promise.allSettled([
    publications.publish(late, { ...tuesday, run: randomUUID(), orders: repeated }),
  ])
  expectRefusal(twice, 'duplicate')

  // Everything is written and the pointer has moved, but the session ends without a commit.
  await expectLostSession(publications.publish(losing(late, 'before'), tuesday))
  const retry = await open()
  const after = await expectCurrent(retry, won.value, 2, correction, 2, '75.0000000000')

  // This time the commit happens and only its answer is lost.
  await expectLostSession(publications.publish(losing(retry, 'after'), tuesday))
  const last = await open()
  const found = await publications.find(last, tuesday.run)
  if (found === undefined) throw new Error('The committed run cannot be found')
  const final = await expectCurrent(last, found, 3, tuesday, 3, '85.0000000000')

  return {
    totals: { ...totals, corrected: after, afterCrash: after, afterLostAnswer: final },
    backfillWaited: true,
    refused: { backfill: 'stale', repeatedOrder: 'duplicate' },
    publications: 3,
  }
}

const reasonOf = (result: PromiseRejectedResult): unknown => result.reason

function expectRefusal(result: PromiseSettledResult<string>, code: string) {
  if (result.status === 'fulfilled') throw new Error(`A build was published, not refused: ${code}`)
  const reason = reasonOf(result)
  if (!(reason instanceof PublicationRefused) || reason.code !== code) throw reason
}

async function expectLostSession(publishing: Promise<string>) {
  const [result] = await Promise.allSettled([publishing])
  if (result.status === 'fulfilled') throw new Error('The interrupted build reported success')
  const reason = reasonOf(result)
  if (!(reason instanceof WarehouseError) || reason.code !== 'closed') throw reason
}

/** Ends the session when the build commits, either before Snowflake hears of it or after. */
const losing = (runner: Runner, when: 'before' | 'after'): Runner => ({
  close: runner.close,
  async run(statement) {
    if (statement.sql !== 'COMMIT') return runner.run(statement)
    if (when === 'after') await runner.run(statement)
    await runner.close()
    throw new WarehouseError('closed')
  },
})

/**
 * Sends the waiter's first write once the holder's has succeeded, while the holder carries on. The
 * holder never waits for anything.
 */
function overlap(holder: Runner, waiter: Runner) {
  const held = Promise.withResolvers<void>()
  let committing = false
  let waited = false
  const isTurn = (sql: string) => sql.startsWith('UPDATE') && sql.includes('SET turns')
  return {
    release: () => held.resolve(),
    waited: () => waited,
    holder: {
      close: holder.close,
      async run(statement) {
        if (statement.sql === 'COMMIT') committing = true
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
        const asked = !committing
        const result = await waiter.run(statement)
        waited = asked && committing
        return result
      },
    } satisfies Runner,
  }
}
