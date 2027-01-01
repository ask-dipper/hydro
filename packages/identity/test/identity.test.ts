import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { inspect } from 'node:util'
import { Pool } from 'pg'
import { postgres } from '../../../test/support/postgres.ts'
import { identity } from '../src/index.ts'

const secret = 'test-only-secret-0123456789-abcdefghijkl'
const maya = { email: 'maya@example.com', password: 'maya-correct-horse' }
const omar = { email: 'omar@example.com', password: 'omar-battery-staple' }

let server: Awaited<ReturnType<typeof postgres>>
let admin: Pool
before(async () => {
  server = await postgres()
  admin = new Pool({ connectionString: server.url })
})
after(async () => {
  await admin.end()
  await server.close()
})

/** An empty database of its own for each test. */
async function database(t: TestContext) {
  const name = `test_${randomBytes(6).toString('hex')}`
  await admin.query(`create database ${name}`)
  const url = new URL(server.url)
  url.pathname = name
  const pool = new Pool({ connectionString: url.href })
  t.after(async () => {
    if (!pool.ended) await pool.end()
  })
  return pool
}

async function setup(t: TestContext) {
  const pool = await database(t)
  return { pool, ids: await identity(pool, secret) }
}

async function login(ids: Awaited<ReturnType<typeof identity>>, who: typeof maya) {
  const handle = await ids.login(who.email, who.password)
  assert.ok(handle)
  return handle
}

async function count(pool: Pool, table: 'user' | 'account' | 'session') {
  const { rowCount } = await pool.query(`select 1 from identity."${table}"`)
  return rowCount
}

/** Makes one kind of write fail with an error that quotes private data. */
async function breakWrites(pool: Pool, operation: 'insert' | 'delete', table: string) {
  await pool.query(`
    create function break_writes() returns trigger language plpgsql as
      $$ begin raise exception 'private ${maya.email} ${maya.password}'; end $$;
    create trigger break_writes before ${operation} on identity."${table}"
      for each row execute function break_writes()`)
}

test('a provisioned user can sign in and keeps the same ID', async (t) => {
  const { pool, ids } = await setup(t)
  const userId = await ids.provision(maya.email, maya.password)
  assert.equal(await count(pool, 'session'), 0)

  const [first, second] = [await login(ids, maya), await login(ids, maya)]
  const [a, b] = [await ids.resolve(first), await ids.resolve(second)]
  assert.equal(a?.userId, userId)
  assert.equal(b?.userId, userId)
  assert.notEqual(a.sessionId, b.sessionId)
  assert.deepEqual(Object.keys(a).sort(), ['sessionId', 'userId'])
})

test('provisioning a taken email fails and changes nothing', async (t) => {
  const { pool, ids } = await setup(t)
  await ids.provision(maya.email, maya.password)
  for (const email of [maya.email, maya.email.toUpperCase()])
    await assert.rejects(ids.provision(email, 'a-different-password'), /EMAIL_TAKEN/)
  assert.equal(await count(pool, 'user'), 1)
  assert.equal(await ids.login(maya.email, 'a-different-password'), null)
  assert.ok(await ids.login(maya.email, maya.password))
})

test('provisioning the same email at once creates one user', async (t) => {
  const { pool, ids } = await setup(t)
  const results = await Promise.allSettled(
    Array.from({ length: 5 }, () => ids.provision(maya.email, maya.password)),
  )
  const created = results.filter((result) => result.status === 'fulfilled')
  assert.equal(created.length, 1)
  assert.equal(await count(pool, 'user'), 1)
  const session = await ids.resolve(await login(ids, maya))
  assert.equal(session?.userId, created[0]?.value)
})

test('an interrupted or invalid provisioning leaves no user behind', async (t) => {
  const { pool, ids } = await setup(t)
  await assert.rejects(ids.provision('not an email', maya.password))
  await assert.rejects(ids.provision(maya.email, 'short'), /PASSWORD_TOO_SHORT/)
  await breakWrites(pool, 'insert', 'account')
  await assert.rejects(ids.provision(maya.email, maya.password))
  assert.equal(await count(pool, 'user'), 0)
})

test('a refused login returns null and starts no session', async (t) => {
  const { pool, ids } = await setup(t)
  await ids.provision(maya.email, maya.password)
  assert.equal(await ids.login(maya.email, 'wrong-password'), null)
  assert.equal(await ids.login('nobody@example.com', maya.password), null)
  assert.equal(await ids.login('not an email', maya.password), null)
  assert.equal(await ids.login(maya.email, 'x'.repeat(10_000)), null)
  assert.equal(await count(pool, 'session'), 0)
})

test('only the exact handle works, not what the database holds', async (t) => {
  const { pool, ids } = await setup(t)
  await ids.provision(maya.email, maya.password)
  const handle = await login(ids, maya)
  const session = await ids.resolve(handle)
  assert.ok(session)
  const { rows } = await pool.query<{ token: string }>('select token from identity.session')
  const token = rows[0]?.token
  assert.ok(token && handle.startsWith(token))

  const other = await identity(pool, 'another-secret-0123456789-abcdefghijkl')
  assert.equal(await other.resolve(handle), null)
  const flipped = (handle[0] === 'A' ? 'B' : 'A') + handle.slice(1)
  for (const bad of [
    '',
    token,
    flipped,
    session.sessionId,
    `x; a=${handle}`,
    `${handle}\r\nx: y`,
  ]) {
    assert.equal(await ids.resolve(bad), null)
    assert.equal(await ids.verify(bad, maya.password), false)
    await ids.logout(bad)
  }
  assert.deepEqual(await ids.resolve(handle), session)
})

test('an expired session stops working', async (t) => {
  const { pool, ids } = await setup(t)
  await ids.provision(maya.email, maya.password)
  const handle = await login(ids, maya)
  await pool.query(`update identity.session set "expiresAt" = now() - interval '1 second'`)
  assert.equal(await ids.verify(handle, maya.password), false)
  assert.equal(await ids.resolve(handle), null)
})

test('verify needs a live session and that user’s own password', async (t) => {
  const { pool, ids } = await setup(t)
  await ids.provision(maya.email, maya.password)
  await ids.provision(omar.email, omar.password)
  const handle = await login(ids, maya)

  assert.equal(await ids.verify(handle, maya.password), true)
  assert.equal(await ids.verify(handle, 'wrong-password'), false)
  assert.equal(await ids.verify(handle, omar.password), false)
  assert.equal(await ids.verify(handle, 'x'.repeat(10_000)), false)
  assert.equal(await count(pool, 'session'), 1)

  await ids.logout(handle)
  assert.equal(await ids.verify(handle, maya.password), false)
})

test('verify fails if the session is revoked during the check', async (t) => {
  const { pool, ids } = await setup(t)
  const userId = await ids.provision(maya.email, maya.password)
  const handle = await login(ids, maya)

  // Holds the check after it has found the session and before it can read the password.
  const blocker = await pool.connect()
  try {
    await blocker.query('begin; lock table identity.account in access exclusive mode')
    const result = ids.verify(handle, maya.password)
    const waiting = `select 1 from pg_locks where not granted and relation = 'identity.account'::regclass`
    const deadline = Date.now() + 5000
    while ((await pool.query(waiting)).rowCount === 0) {
      assert.ok(Date.now() < deadline, 'Password check did not reach the credential read')
      await sleep(10)
    }
    await ids.revokeAll(userId)
    await blocker.query('commit')
    assert.equal(await result, false)
  } finally {
    blocker.release(true)
  }
})

test('logout ends one session and revokeAll ends one user’s sessions', async (t) => {
  const { ids } = await setup(t)
  const userId = await ids.provision(maya.email, maya.password)
  await ids.provision(omar.email, omar.password)
  const [a, b, c] = [await login(ids, maya), await login(ids, maya), await login(ids, maya)]
  const omarHandle = await login(ids, omar)

  await ids.logout(a)
  await ids.logout(a)
  assert.equal(await ids.resolve(a), null)
  assert.ok(await ids.resolve(b))

  await ids.revokeAll('unknown-user')
  await ids.revokeAll(userId)
  assert.equal(await ids.resolve(b), null)
  assert.equal(await ids.resolve(c), null)
  assert.ok(await ids.resolve(omarHandle))
})

test('servers starting together share one set of tables, and sessions survive a restart', async (t) => {
  const pool = await database(t)
  // The platform may have its own table with the same name.
  await pool.query('create table session (mine int)')
  const [first] = await Promise.all([1, 2, 3].map(() => identity(pool, secret)))
  assert.ok(first)
  const userId = await first.provision(maya.email, maya.password)
  const handle = await login(first, maya)

  const restarted = await identity(pool, secret)
  assert.equal((await restarted.resolve(handle))?.userId, userId)
  const { rows } = await pool.query(
    `select table_name from information_schema.tables where table_schema = 'public'`,
  )
  assert.deepEqual(rows, [{ table_name: 'session' }])
})

test('the given secret is the one used, and a weak one is refused', async (t) => {
  const { pool, ids } = await setup(t)
  await ids.provision(maya.email, maya.password)
  const handle = await login(ids, maya)

  process.env['BETTER_AUTH_SECRETS'] = '1:environment-secret-0123456789-abcdefgh'
  t.after(() => delete process.env['BETTER_AUTH_SECRETS'])
  assert.ok(await (await identity(pool, secret)).resolve(handle))
  await assert.rejects(identity(pool, 'too-short'), /32 characters/)
})

test('a database failure is reported, and nothing private is printed or thrown', async (t) => {
  const { pool, ids } = await setup(t)
  let printed = ''
  for (const stream of [process.stdout, process.stderr])
    t.mock.method(stream, 'write', (text: string | Uint8Array) => {
      printed += Buffer.from(text).toString()
      return true
    })

  const userId = await ids.provision(maya.email, maya.password)
  const handle = await login(ids, maya)
  await ids.login(maya.email, 'wrong-password')
  const errors: unknown[] = []
  const fails = async (work: Promise<unknown>) => {
    await assert.rejects(work, (error) => errors.push(error) > 0)
  }
  await fails(ids.provision(maya.email, maya.password))
  // Two installers at once: Postgres quotes the email when the second one loses.
  await Promise.allSettled([1, 2, 3].map(() => ids.provision(omar.email, omar.password)))
  await breakWrites(pool, 'delete', 'session')
  await fails(ids.logout(handle))
  await fails(ids.revokeAll(userId))
  assert.ok(await ids.resolve(handle))

  await pool.query('drop table identity.account')
  await fails(ids.login(maya.email, maya.password))
  await fails(ids.verify(handle, maya.password))
  await pool.end()
  await fails(ids.resolve(handle))
  await fails(ids.provision(omar.email, omar.password))
  await fails(identity(pool, secret))
  t.mock.restoreAll()

  const seen = printed + inspect(errors, { depth: 10, showHidden: true })
  for (const value of [maya.email, maya.password, omar.email, omar.password, secret, handle])
    assert.ok(!seen.includes(value))
})
