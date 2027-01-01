/**
 * Totals the records in the current copy that `test/record-copy.ts` leaves in one disposable test
 * schema, and names every record behind the total. Internal: the host chooses the schema, and
 * callers supply no SQL, names or credentials.
 *
 * It answers completely or not at all. It does not say how fresh the copy is.
 */
import type { Driver } from './driver.ts'
import { type Cell, openSession, WarehouseError, type WarehouseOptions } from './session.ts'

/** A schema the host approved. Names are in upper case, as Snowflake stores them. */
export interface RecordSource {
  /** Marked as a test or development database by its name. */
  database: string
  schema: string
}
export interface RecordLineage {
  record: string
  version: number
  /** The full workspace commit at the record's last save. */
  revision: string
  amount: number
  /** Whether the record counts towards the total. */
  matched: boolean
}
export interface RecordTotal {
  /** The published copy. */
  publication: string
  /** The run that read the source. */
  snapshot: string
  /** Grows with every save, so it is the sum of the versions. */
  generation: number
  /** When the source was read, in UTC to the millisecond. */
  observed_at: string
  rows: number
  /** How many records matched. */
  count: number
  /** An exact integer, or null when no record matched. */
  sum: string | null
  /** Every record in the copy, in ID order. */
  lineage: RecordLineage[]
}

const MAX_RECORDS = 1000
const MAX_VERSION = 2_147_483_647 // A Postgres integer.

const DATABASE = /^[A-Z_][A-Z0-9_]{0,254}$/
const TEST_ONLY = /(?:^|_)(?:DEV|DEVELOPMENT|TEST)(?:_|$)/
const FORBIDDEN = /PROD|ADMIN/
const SCHEMA = /^DIPPER_TEST_[0-9A-F]{32}$/
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const REVISION = /^[0-9a-f]{40}([0-9a-f]{24})?$/
const INTEGER = /^(?:0|-?[1-9]\d{0,37})$/

/**
 * The only read. One statement, so the pointer, the totals and the rows come from the same moment.
 * Each row repeats the copy's own columns, which come first. Without a current copy there are none.
 */
const read = (scope: string) => `SELECT m.copy_id, m.run_id, m.generation,
  TO_CHAR(m.observed_at, 'YYYY-MM-DD"T"HH24:MI:SS.FF3"Z"'), m.records,
  COUNT(e.record_id) OVER (),
  COUNT(CASE WHEN r.record_state = 'ready' THEN 1 END) OVER (),
  TO_VARCHAR(SUM(CASE WHEN r.record_state = 'ready' THEN r.amount END) OVER ()),
  r.record_id, r.record_version, r.source_revision, TO_VARCHAR(r.amount), r.record_state
${tables(scope)}
ORDER BY r.record_id`
const tables = (scope: string) => `FROM ${scope}.COPY_CONTROL c
JOIN ${scope}.RECORD_COPY m ON m.copy_id = c.current_copy
  AND m.generation = c.generation AND m.copy_state = 'published'
JOIN ${scope}.RECORD_ROW r ON r.copy_id = m.copy_id
LEFT JOIN ${scope}.RECORD_ERASURE e ON e.record_id = r.record_id`

const SHARED = 8
const COLUMNS = 13

function prepare({ database, schema }: RecordSource) {
  // The type check matters: a pattern alone would accept an array holding one name.
  if (
    typeof database !== 'string' ||
    typeof schema !== 'string' ||
    !DATABASE.test(database) ||
    !TEST_ONLY.test(database) ||
    FORBIDDEN.test(database) ||
    !SCHEMA.test(schema)
  )
    throw new WarehouseError('invalid_request')
  return `${database}.${schema}`
}

/** Never says which value was wrong. */
function ensure(condition: boolean): asserts condition {
  if (!condition) throw new WarehouseError('query_failed')
}
function text(cell: Cell | undefined, pattern: RegExp) {
  ensure(typeof cell === 'string' && pattern.test(cell))
  return cell
}
function integer(cell: Cell | undefined) {
  const value = Number(text(cell, INTEGER))
  ensure(Number.isSafeInteger(value))
  return value
}
function instant(cell: Cell | undefined) {
  ensure(typeof cell === 'string')
  const time = Date.parse(cell)
  ensure(!Number.isNaN(time) && new Date(time).toISOString() === cell)
  return cell
}

function recordIn(row: Cell[]): RecordLineage {
  const [id, version, revision, amount, state] = row.slice(SHARED)
  ensure(state === 'ready' || state === 'draft')
  const record = {
    record: text(id, UUID),
    version: integer(version),
    revision: text(revision, REVISION),
    amount: integer(amount),
    matched: state === 'ready',
  }
  ensure(record.version >= 1 && record.version <= MAX_VERSION)
  return record
}

/** Works the totals out again from the rows and requires Snowflake's to agree. */
function interpret(rows: Cell[][]): RecordTotal {
  const [first] = rows
  ensure(first !== undefined)
  ensure(
    rows.every(
      (row) =>
        row.length === COLUMNS && row.slice(0, SHARED).every((cell, at) => cell === first[at]),
    ),
  )
  const [publication, snapshot, generation, observedAt, records, erased, matched, total] = first
  const lineage = rows.map(recordIn)
  // Strictly rising IDs also rule out a record that appears twice.
  ensure(lineage.every(({ record }, at) => at === 0 || (lineage[at - 1]?.record ?? '') < record))

  const ready = lineage.filter((record) => record.matched)
  const sum = ready.length
    ? String(ready.reduce((sofar, { amount }) => sofar + BigInt(amount), 0n))
    : null
  // No overflow: 1000 of the largest versions add up to a safe integer.
  const versions = lineage.reduce((sofar, { version }) => sofar + version, 0)
  ensure(integer(records) === rows.length)
  ensure(integer(erased) === 0)
  ensure(integer(matched) === ready.length)
  ensure(total === sum)
  ensure(integer(generation) === versions)
  return {
    publication: text(publication, UUID),
    snapshot: text(snapshot, UUID),
    generation: versions,
    observed_at: instant(observedAt),
    rows: rows.length,
    count: ready.length,
    sum,
    lineage,
  }
}

/** Signs in, reads the current copy in one statement and signs out. */
export async function recordTotal(
  options: WarehouseOptions,
  source: RecordSource,
  load: () => Promise<Driver>,
): Promise<RecordTotal> {
  const scope = prepare(source)
  const statement = { sql: read(scope), binds: [] }
  const { signal } = options
  const session = await openSession(options, load)
  let result: RecordTotal
  let signedOut: boolean
  try {
    result = interpret((await session.query({ ...statement, maxRows: MAX_RECORDS })).rows)
  } finally {
    signedOut = await session.close()
  }
  if (!signedOut) throw new WarehouseError('unavailable')
  // The session stops listening once it starts to close.
  if (signal?.aborted) throw new WarehouseError('cancelled')
  return result
}
