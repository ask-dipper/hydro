// Internal to the Snowflake proofs. No network request until the operator
// selects a test database and a test identity. Exactly one creator per scope.
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Driver } from '../src/driver.ts'
import { openRunner, type WarehouseOptions, WarehouseError } from '../src/session.ts'
import { isTestName } from './stage.ts'

export interface Schema {
  database: string
  name: string
  owner: string
  /** A random comment that only this proof knows, so a schema with it is the one it created. */
  marker: string
}

export function proofSchema(options: WarehouseOptions, database: string) {
  if (![database, options.user, options.role, options.compute].every(isTestName))
    throw new WarehouseError('invalid_request')
  const hex = () => randomUUID().replaceAll('-', '').toUpperCase()
  return {
    database: database.toUpperCase(),
    name: `DIPPER_TEST_${hex()}`,
    owner: options.role.toUpperCase(),
    marker: `DIPPER_PROOF_${hex()}`,
  }
}

/** Kinds of object the proof never creates, with the column that names their schema. */
const OTHERS = {
  SEQUENCES: 'sequence_schema',
  STAGES: 'stage_schema',
  FILE_FORMATS: 'file_format_schema',
  FUNCTIONS: 'function_schema',
  PROCEDURES: 'procedure_schema',
  PIPES: 'pipe_schema',
}

/**
 * Only in a disposable database with no other writers. Recheck our random marker and refuse
 * unexpected tables and common object kinds. RESTRICT does not prevent unrelated objects
 * inside the schema from being dropped, so isolation is a prerequisite.
 * If the schema is not there, an unanswered request may still create it later, so that is false too.
 */
export async function removeProof(
  given: WarehouseOptions,
  { database, name, owner, marker }: Schema,
  own: {
    tables: readonly string[]
    views?: readonly string[]
    quoted?: boolean
    neverCreated?: boolean
  },
  load: () => Promise<Driver>,
) {
  const options = { ...given }
  delete options.signal // A cancelled proof must still clean up.
  const { tables, views = [] } = own
  if (
    ![database, owner, options.user, options.compute].every(isTestName) ||
    owner !== options.role.toUpperCase() ||
    !/^DIPPER_TEST_[A-F0-9]{32}$/.test(name) ||
    !/^DIPPER_PROOF_[A-F0-9]{32}$/.test(marker) ||
    !tables.length ||
    ![...tables, ...views].every((s) => /^[A-Z_][A-Z0-9_]*$/.test(s))
  )
    throw new WarehouseError('invalid_request')
  const part = (s: string) => (own.quoted ? '"' + s + '"' : s)
  const metadata = part(database) + '.INFORMATION_SCHEMA'
  const list = (a: readonly string[]) => a.map((t) => "'" + t + "'").join(', ')
  const view = views.length ? ` OR (table_type = 'VIEW' AND table_name IN (${list(views)}))` : ''
  const runner = await openRunner(options, load, database)
  const others = Object.entries(OTHERS).map(
    ([view, column]) => `(SELECT COUNT(*) FROM ${metadata}.${view} WHERE ${column} = '${name}')`,
  )
  const drop = async () => {
    // An object with a missing property counts as a stranger.
    const { rows } = await runner.run({
      sql: `SELECT s.schema_owner, s.comment, s.is_transient,
  (SELECT COUNT(*) FROM ${metadata}.TABLES WHERE table_schema = '${name}'
    AND NOT COALESCE(table_owner = '${owner}' AND (
      (table_type = 'BASE TABLE' AND is_transient = 'YES' AND table_name IN (${list(tables)}))${view}), FALSE))
  + ${others.join('\n  + ')}
FROM ${metadata}.SCHEMATA s WHERE s.schema_name = '${name}'`,
      maxRows: 1,
    })
    if (rows.length === 0) return own.neverCreated === true
    if (!isDeepStrictEqual(rows, [[owner, marker, 'YES', '0']])) return false
    await runner.run({ sql: `DROP SCHEMA ${part(database)}.${part(name)} RESTRICT`, maxRows: 1 })
    const { rows: left } = await runner.run({
      sql: `SELECT COUNT(*) FROM ${metadata}.SCHEMATA WHERE schema_name = '${name}'`,
      maxRows: 1,
    })
    return left[0]?.[0] === '0'
  }
  const [result] = await Promise.allSettled([drop()])
  const signedOut = await runner.close()
  return { removed: result.status === 'fulfilled' && result.value, signedOut }
}
