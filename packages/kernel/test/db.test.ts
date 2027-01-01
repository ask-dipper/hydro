import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { postgres } from '../../../test/support/postgres.ts'
import { Pool, transaction } from '../src/index.ts'

test('losing one checked out connection fails the transaction without crashing the server', async (t) => {
  const db = await postgres()
  const pool = new Pool({ connectionString: db.url })
  t.after(async () => {
    await pool.end()
    await db.close()
  })
  await assert.rejects(
    transaction(pool, async (tx) => {
      const { rows } = await tx.query<{ id: number }>('select pg_backend_pid() as id')
      await pool.query('select pg_terminate_backend($1,1000)', [rows[0]?.id])
      await delay(50)
      await tx.query('select 1')
    }),
  )
  assert.equal((await transaction(pool, (tx) => tx.query('select 1'))).rowCount, 1)
})
