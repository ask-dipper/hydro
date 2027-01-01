import type { Driver } from './driver.ts'
import { openSession, WarehouseError, type WarehouseOptions } from './session.ts'

/** One table or view chosen by the host. Each part is an upper-case name that needs no quotes. */
export interface ProbeTable {
  database: string
  schema: string
  table: string
}

const PART = /^[A-Z_][A-Z0-9_]{0,127}$/

/**
 * Checks that a verified session can read one table, and whether it has a row. Resolves only after
 * Snowflake confirms the sign-out. A diagnostic, not a governed metric: it counts at most one row
 * and applies no row or column rules, so never show its answer as business data.
 */
export async function preflight(
  options: WarehouseOptions,
  { database, schema, table }: ProbeTable,
  load: () => Promise<Driver>,
): Promise<boolean> {
  const parts = [database, schema, table]
  // The type check matters: a pattern alone would accept an array holding one name.
  if (!parts.every((part) => typeof part === 'string' && PART.test(part)))
    throw new WarehouseError('invalid_request')
  const session = await openSession(options, load)
  let signedOut = false
  let hasRows: boolean
  try {
    const { rows } = await session.query({
      sql: `SELECT COUNT(*) FROM (SELECT 1 FROM ${parts.join('.')} LIMIT 1)`,
      maxRows: 1,
    })
    const [row] = rows
    const count = row?.[0]
    if (row?.length !== 1 || (count !== '0' && count !== '1'))
      throw new WarehouseError('query_failed')
    hasRows = count === '1'
  } finally {
    signedOut = await session.close()
  }
  if (!signedOut) throw new WarehouseError('unavailable')
  return hasRows
}
