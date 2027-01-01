/**
 * Copies editable records to Snowflake so that an erased record cannot come back. A throwaway
 * proof for a disposable test schema, not a product write path. It covers these tables only, never
 * Time Travel, backups or query history.
 */
import { createHash, randomUUID } from 'node:crypto'
import { type Bind, type Cell, type Runner, WarehouseError } from '../src/session.ts'

const MESSAGES = {
  invalid: 'The snapshot is not valid',
  conflict: 'The run already staged something else',
  erased: 'The snapshot holds an erased record',
  stale: 'A snapshot at least as new was already published',
  older: 'A record is behind, or differs from, a version already copied',
  incomplete: 'The stored copy does not match its snapshot',
}
export type CopyRefusalCode = keyof typeof MESSAGES

/** Nothing changed. The message never holds a record. */
export class CopyRefused extends Error {
  override name = 'CopyRefused'
  readonly code: CopyRefusalCode
  constructor(code: CopyRefusalCode) {
    super(MESSAGES[code])
    this.code = code
  }
}

export interface SourceRecord {
  id: string
  version: number
  amount: number
  state: 'draft' | 'ready'
  /** The full workspace commit at the record's last save. */
  revision: string
}
export interface Snapshot {
  run: string
  /** Grows with every change to the source. */
  generation: number
  /** When the source was read, in UTC to the millisecond. */
  observedAt: string
  records: readonly SourceRecord[]
}
/** One published record and exactly what it was copied from. */
export interface Lineage extends SourceRecord {
  copy: string
  generation: number
  observedAt: string
}
export interface ReadySummary {
  copy: string
  generation: number
  observedAt: string
  count: number
  /** An exact integer, or null without ready records. */
  sum: string | null
}
export interface Remains {
  /** Rows with the record in any copy, staged or published. */
  rows: number
  fences: number
  /** Fingerprints still kept for copies that held an erased record. */
  digests: number
}

/** The only tables a proof schema holds. */
export const COPY_TABLES = ['COPY_CONTROL', 'RECORD_COPY', 'RECORD_ROW', 'RECORD_ERASURE'] as const

const SCOPE = /^[A-Z_][A-Z0-9_]{0,254}\.DIPPER_TEST_[0-9A-F]{32}$/
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const REVISION = /^[0-9a-f]{40}([0-9a-f]{24})?$/
const MAX_RECORDS = 1000
const TIME = `'YYYY-MM-DD"T"HH24:MI:SS.FF3"Z"'`

/** All the SQL there is. `scope` is the only text added to it, and values are always bound. */
function statements(scope: string) {
  if (!SCOPE.test(scope)) throw new WarehouseError('invalid_request')
  const [control, copy, row, erasure] = COPY_TABLES.map((table) => `${scope}.${table}`)
  const holding = `(SELECT copy_id FROM ${row} WHERE record_id = ?)`
  return {
    create: [
      `CREATE TRANSIENT TABLE ${copy} (copy_id VARCHAR NOT NULL, run_id VARCHAR NOT NULL,
  content_digest VARCHAR, generation INTEGER NOT NULL, observed_at TIMESTAMP_NTZ(3) NOT NULL,
  records INTEGER NOT NULL, copy_state VARCHAR NOT NULL)`,
      `CREATE TRANSIENT TABLE ${row} (copy_id VARCHAR NOT NULL, record_id VARCHAR NOT NULL,
  record_version INTEGER NOT NULL, amount INTEGER NOT NULL, record_state VARCHAR NOT NULL,
  source_revision VARCHAR NOT NULL)`,
      `CREATE TRANSIENT TABLE ${erasure} (record_id VARCHAR NOT NULL, erased_at TIMESTAMP_NTZ NOT NULL)`,
      `CREATE TRANSIENT TABLE ${control} AS
SELECT 0::INTEGER AS turns, 0::INTEGER AS generation, NULL::VARCHAR AS current_copy`,
    ],
    begin: 'BEGIN TRANSACTION',
    // Locks the table until the transaction ends. INSERT does not wait for other writers, so every
    // writer comes here first, and checks in a later statement to see what was committed meanwhile.
    turn: `UPDATE ${control} SET turns = turns + 1`,
    commit: 'COMMIT',
    rollback: 'ROLLBACK',
    find: `SELECT copy_id, content_digest, copy_state FROM ${copy} WHERE run_id = ?`,
    copy: `INSERT INTO ${copy}
  (copy_id, run_id, content_digest, generation, observed_at, records, copy_state)
SELECT ?, ?, ?, ?, TO_TIMESTAMP_NTZ(?, ${TIME}), ?, 'staged'`,
    rows: `INSERT INTO ${row}
  (copy_id, record_id, record_version, amount, record_state, source_revision)
SELECT ?, f.value:id::VARCHAR, f.value:version::INTEGER, f.value:amount::INTEGER,
  f.value:state::VARCHAR, f.value:revision::VARCHAR
FROM (SELECT PARSE_JSON(?) AS body) j, LATERAL FLATTEN(INPUT => j.body) f`,
    // Snowflake does not enforce unique keys, so the stored rows are counted. The last count
    // compares each record with every copy that readers were ever given.
    check: `WITH mine AS (SELECT * FROM ${row} WHERE copy_id = ?)
SELECT m.copy_state, m.generation, c.generation, m.records,
  (SELECT COUNT(*) FROM mine),
  (SELECT COUNT(DISTINCT record_id) FROM mine
    WHERE record_version >= 1 AND record_state IN ('draft', 'ready')),
  (SELECT COUNT(*) FROM mine JOIN ${erasure} e ON e.record_id = mine.record_id),
  (SELECT COUNT(*) FROM mine JOIN ${row} r ON r.record_id = mine.record_id
    JOIN ${copy} p ON p.copy_id = r.copy_id AND p.copy_state <> 'staged'
    WHERE r.record_version > mine.record_version OR (r.record_version = mine.record_version
      AND (r.amount <> mine.amount OR r.record_state <> mine.record_state
        OR r.source_revision <> mine.source_revision)))
FROM ${copy} m CROSS JOIN ${control} c WHERE m.copy_id = ?`,
    mark: `UPDATE ${copy} SET copy_state = 'published' WHERE copy_id = ? AND copy_state = 'staged'`,
    move: `UPDATE ${control} SET current_copy = ?, generation = ? WHERE generation < ?`,
    fenced: `SELECT COUNT(*) FROM ${erasure} WHERE record_id = ?`,
    fence: `INSERT INTO ${erasure} (record_id, erased_at) SELECT ?, SYSDATE()`,
    // A digest of so few values can be guessed, so it goes too.
    discard: `UPDATE ${copy} SET copy_state = 'erased', content_digest = NULL
WHERE copy_id IN ${holding}`,
    withdraw: `UPDATE ${control} SET current_copy = NULL WHERE current_copy IN ${holding}`,
    erase: `DELETE FROM ${row} WHERE record_id = ?`,
    fences: `SELECT record_id FROM ${erasure} ORDER BY record_id`,
    remains: `SELECT (SELECT COUNT(*) FROM ${row} WHERE record_id = ?),
  (SELECT COUNT(*) FROM ${erasure} WHERE record_id = ?),
  (SELECT COUNT(*) FROM ${copy} WHERE copy_state = 'erased' AND content_digest IS NOT NULL)`,
    // Each read is one statement, so the pointer and the rows come from the same moment.
    lineage: `SELECT r.record_id, r.record_version, TO_VARCHAR(r.amount), r.record_state,
  r.source_revision, m.copy_id, m.generation, TO_CHAR(m.observed_at, ${TIME})
FROM ${control} c JOIN ${copy} m ON m.copy_id = c.current_copy
JOIN ${row} r ON r.copy_id = m.copy_id ORDER BY r.record_id`,
    summary: `SELECT m.copy_id, m.generation, TO_CHAR(m.observed_at, ${TIME}),
  COUNT(r.record_id), TO_VARCHAR(SUM(r.amount))
FROM ${control} c JOIN ${copy} m ON m.copy_id = c.current_copy
LEFT JOIN ${row} r ON r.copy_id = m.copy_id AND r.record_state = 'ready'
GROUP BY m.copy_id, m.generation, m.observed_at`,
  }
}

const isInstant = (time: string) => {
  const parsed = Date.parse(time)
  return !Number.isNaN(parsed) && new Date(parsed).toISOString() === time
}
const isPositive = (value: number) => Number.isSafeInteger(value) && value >= 1

/** Everything that can be decided without Snowflake. */
function prepare({ run, generation, observedAt, records }: Snapshot) {
  if (
    !UUID.test(run) ||
    !isPositive(generation) ||
    !isInstant(observedAt) ||
    records.length > MAX_RECORDS ||
    new Set(records.map(({ id }) => id)).size !== records.length ||
    !records.every(
      ({ id, version, amount, state, revision }) =>
        UUID.test(id) &&
        isPositive(version) &&
        Number.isSafeInteger(amount) &&
        ['draft', 'ready'].includes(state) &&
        REVISION.test(revision),
    )
  )
    throw new CopyRefused('invalid')
  const rows = JSON.stringify(
    records
      .map(({ id, version, amount, state, revision }) => ({ id, version, amount, state, revision }))
      .toSorted((a, b) => (a.id < b.id ? -1 : 1)),
  )
  const content = JSON.stringify([run, generation, observedAt, rows])
  return { rows, digest: createHash('sha256').update(content).digest('hex') }
}

/** A cell that must be a whole number. */
function whole(cell: Cell | undefined) {
  const value = typeof cell === 'string' && /^\d+$/.test(cell) ? Number(cell) : Number.NaN
  if (!Number.isSafeInteger(value)) throw new WarehouseError('query_failed')
  return value
}
function text(cell: Cell | undefined) {
  if (typeof cell !== 'string') throw new WarehouseError('query_failed')
  return cell
}

const one = async (runner: Runner, sql: string, binds: Bind[] = []) =>
  (await runner.run({ sql, binds, maxRows: 1 })).rows[0]
/** Runs a write and returns how many rows Snowflake says it changed. */
const change = async (runner: Runner, sql: string, binds: Bind[] = []) =>
  whole((await one(runner, sql, binds))?.[0])
const changeOne = async (runner: Runner, sql: string, binds: Bind[] = []) => {
  if ((await change(runner, sql, binds)) !== 1) throw new WarehouseError('query_failed')
}

/** The copies in one disposable schema, written as `DATABASE.SCHEMA`. */
export function recordCopiesIn(scope: string) {
  const sql = statements(scope)

  /** Takes the only turn, then commits, unless `work` finds that there is nothing to change. */
  async function inTurn<T>(
    session: Runner,
    work: (runner: Runner) => Promise<{ result: T; changed: boolean }>,
  ): Promise<T> {
    // Never send ROLLBACK after a lost answer. The lost write could arrive after it and then run
    // outside the transaction.
    let answered = false
    const runner: Runner = {
      close: session.close,
      async run(statement) {
        answered = false
        const result = await session.run(statement)
        answered = true
        return result
      },
    }
    try {
      await runner.run({ sql: sql.begin, maxRows: 1 })
      await changeOne(runner, sql.turn)
      const { result, changed } = await work(runner)
      await runner.run({ sql: changed ? sql.commit : sql.rollback, maxRows: 1 })
      return result
    } catch (error) {
      const refused =
        error instanceof WarehouseError &&
        error.code === 'query_failed' &&
        /^00\d{4}$/.test(error.snowflakeCode ?? '')
      if (answered || refused)
        await session.run({ sql: sql.rollback, maxRows: 1 }).catch(() => session.close())
      else await session.close()
      throw error
    }
  }

  /** Call it only during a turn. Erasure is checked first, so it wins over every other answer. */
  async function check(runner: Runner, id: string) {
    const found = await one(runner, sql.check, [id, id])
    if (found?.length !== 8) throw new WarehouseError('query_failed')
    const state = text(found[0])
    const [generation, published, records, rows, valid, erased, behind] = found.slice(1).map(whole)
    if (generation === undefined || published === undefined)
      throw new WarehouseError('query_failed')
    if (state === 'erased' || erased !== 0) throw new CopyRefused('erased')
    if (state === 'published') return { generation, published: true }
    if (state !== 'staged') throw new CopyRefused('incomplete')
    if (generation <= published) throw new CopyRefused('stale')
    if (behind !== 0) throw new CopyRefused('older')
    if (rows !== records || valid !== records) throw new CopyRefused('incomplete')
    return { generation, published: false }
  }

  return {
    async create(runner: Runner) {
      for (const statement of sql.create) await runner.run({ sql: statement, maxRows: 1 })
    },

    /** Stores a snapshot that readers cannot see yet. Repeating a run returns the first copy. */
    async stage(session: Runner, snapshot: Snapshot): Promise<string> {
      const { run, generation, observedAt, records } = snapshot
      const { rows, digest } = prepare(snapshot)
      return inTurn(session, async (runner) => {
        const earlier = await one(runner, sql.find, [run])
        if (earlier) {
          if (earlier[2] === 'erased') throw new CopyRefused('erased')
          if (earlier[1] !== digest) throw new CopyRefused('conflict')
          return { result: text(earlier[0]), changed: false }
        }
        const id = randomUUID()
        const about = [id, run, digest, generation, observedAt, records.length]
        await changeOne(runner, sql.copy, about)
        if ((await change(runner, sql.rows, [id, rows])) !== records.length)
          throw new CopyRefused('incomplete')
        await check(runner, id)
        return { result: id, changed: true }
      })
    },

    /**
     * Shows a staged copy to readers, or refuses and changes nothing. Repeating it is safe, so after
     * a lost answer call it again from a new session.
     */
    publish(session: Runner, id: string): Promise<void> {
      return inTurn(session, async (runner) => {
        const { generation, published } = await check(runner, id)
        if (published) return { result: undefined, changed: false }
        await changeOne(runner, sql.mark, [id])
        await changeOne(runner, sql.move, [id, generation, generation])
        return { result: undefined, changed: true }
      })
    },

    /**
     * Removes a record from every copy and leaves a fence with only its ID. If the current copy held
     * it, readers have no copy until a clean one is published. False if it was already fenced.
     */
    async erase(session: Runner, record: string): Promise<boolean> {
      if (!UUID.test(record)) throw new CopyRefused('invalid')
      return inTurn(session, async (runner) => {
        const isNew = whole((await one(runner, sql.fenced, [record]))?.[0]) === 0
        if (isNew) await changeOne(runner, sql.fence, [record])
        await change(runner, sql.withdraw, [record])
        await change(runner, sql.discard, [record])
        await change(runner, sql.erase, [record])
        return { result: isNew, changed: true }
      })
    },

    /** What became of a run whose answer was lost. */
    async find(runner: Runner, run: string): Promise<{ id: string; state: string } | undefined> {
      const row = await one(runner, sql.find, [run])
      return row && { id: text(row[0]), state: text(row[2]) }
    },

    /** The erased records. A restored source must drop these before it copies again. */
    async fences(runner: Runner): Promise<string[]> {
      const { rows } = await runner.run({ sql: sql.fences, maxRows: MAX_RECORDS })
      return rows.map(([id]) => text(id))
    },

    async remains(runner: Runner, record: string): Promise<Remains> {
      const row = await one(runner, sql.remains, [record, record])
      return { rows: whole(row?.[0]), fences: whole(row?.[1]), digests: whole(row?.[2]) }
    },

    /** The records in the current copy, in ID order. */
    async lineage(runner: Runner): Promise<Lineage[]> {
      const { rows } = await runner.run({ sql: sql.lineage, maxRows: MAX_RECORDS })
      return rows.map((row) => {
        const state = text(row[3])
        if (state !== 'draft' && state !== 'ready') throw new WarehouseError('query_failed')
        return {
          id: text(row[0]),
          version: whole(row[1]),
          amount: Number(text(row[2])),
          state,
          revision: text(row[4]),
          copy: text(row[5]),
          generation: whole(row[6]),
          observedAt: text(row[7]),
        }
      })
    },

    /** Counts and adds up the ready records, or undefined if readers have no copy. */
    async summary(runner: Runner): Promise<ReadySummary | undefined> {
      const row = await one(runner, sql.summary)
      return (
        row && {
          copy: text(row[0]),
          generation: whole(row[1]),
          observedAt: text(row[2]),
          count: whole(row[3]),
          sum: row[4] === null ? null : text(row[4]),
        }
      )
    },
  }
}
