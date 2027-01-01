import { readFile } from 'node:fs/promises'
import { Pool, type PoolClient } from 'pg'
import { checked, type Static, type TSchema } from './schema.ts'

export { Pool }
export type Tx = PoolClient

export async function migrate(pool: Pool) {
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8')
  await transaction(pool, async (tx) => {
    await tx.query(schema)
  })
}

export async function transaction<T>(pool: Pool, work: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await pool.connect()
  let broken = false
  // pg removes its idle error listener at checkout. A disconnect between two
  // queries must fail this transaction, not take out every in-flight action.
  const lost = () => {
    broken = true
  }
  tx.on('error', lost)
  try {
    await tx.query('begin')
    const result = await work(tx)
    await tx.query('commit')
    return result
  } catch (error) {
    await tx.query('rollback').catch(() => {
      broken = true
    })
    throw error
  } finally {
    tx.off('error', lost)
    tx.release(broken)
  }
}

// Treat driver output as untrusted, including fields decoded from jsonb.
export async function rows<S extends TSchema>(
  tx: Tx,
  schema: S,
  sql: string,
  values: unknown[] = [],
): Promise<Static<S>[]> {
  const result = await tx.query<Record<string, unknown>>(sql, values)
  return result.rows.map((row) => checked(schema, row))
}

export async function one<S extends TSchema>(
  tx: Tx,
  schema: S,
  sql: string,
  values: unknown[] = [],
): Promise<Static<S>> {
  const found = await rows(tx, schema, sql, values)
  const [row] = found
  if (row === undefined || found.length !== 1) throw new Error('Expected one row')
  return row
}
