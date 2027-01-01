import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { postgres } from './support/postgres.ts'

const run = promisify(execFile)
const helper = join(import.meta.dirname, 'support/postgres.ts')

async function open(t: TestContext) {
  const db = await postgres()
  t.after(db.close)
  return db
}

/** Points a login at another database on the same server. */
function at(url: string, database: string) {
  const next = new URL(url)
  next.pathname = database
  return next.href
}
const nameOf = (url: string) => new URL(url).pathname.slice(1)

async function query(url: string, sql: string, values: unknown[] = []) {
  const client = new Client({ connectionString: url })
  client.on('error', () => {})
  await client.connect()
  try {
    return (await client.query<Record<string, unknown>>(sql, values)).rows
  } finally {
    await client.end()
  }
}
const denied = { code: '42501' }

test('each database starts empty and only its own login can enter', async (t) => {
  const [a, b] = await Promise.all([open(t), open(t)])
  assert.equal(new URL(a.url).port, new URL(b.url).port)
  await query(a.url, `create table note as select 'private' body`)
  // Tests may create more databases. Postgres would let every login into this one.
  const extra = `extra_${nameOf(a.url)}`
  await query(a.url, `create database ${extra}`)
  await query(at(a.url, extra), 'create table note (body text)')

  assert.deepEqual(await query(b.url, `select to_regclass('note') found`), [{ found: null }])
  for (const database of [nameOf(a.url), extra, 'postgres', 'template1'])
    await assert.rejects(query(at(b.url, database), 'select 1'), denied, database)
  for (const database of [nameOf(a.url), extra, 'template0'])
    await assert.rejects(query(b.url, `create database copy template ${database}`), denied)
})

test('a login cannot administer the server or lift its own limits', async (t) => {
  const { url } = await open(t)
  const [role] = await query(
    url,
    `select rolsuper, rolcreaterole, rolreplication, rolbypassrls,
      (select count(*)::int from pg_auth_members where member=r.oid) memberships
    from pg_roles r where rolname=current_user`,
  )
  assert.deepEqual(role, {
    rolsuper: false,
    rolcreaterole: false,
    rolreplication: false,
    rolbypassrls: false,
    memberships: 0,
  })
  for (const sql of [
    'create role intruder',
    'alter system set max_connections=1',
    "copy (select 1) to program 'true'",
    'set role postgres',
    'set event_triggers=off',
    'drop schema test_isolation cascade',
  ])
    await assert.rejects(query(url, sql), denied, sql)
})

test('closing disconnects the login and deletes everything it made', async (t) => {
  const [a, b] = await Promise.all([open(t), open(t)])
  const name = nameOf(a.url)
  const extra = `Extra "${name}"`
  await query(a.url, `create database "${extra.replaceAll('"', '""')}"`)
  const busy = new Client({ connectionString: a.url })
  busy.on('error', () => {})
  await busy.connect()
  const interrupted = assert.rejects(busy.query('select pg_sleep(60)'))

  const closing = a.close()
  assert.equal(a.close(), closing)
  await closing
  await a.close()
  await interrupted
  await assert.rejects(query(a.url, 'select 1'))
  assert.deepEqual(
    await query(
      b.url,
      `select datname from pg_database where datname=any($1)
      union all select rolname from pg_roles where rolname=$2`,
      [[name, extra], name],
    ),
    [],
  )
  // The next database is new, on the same server.
  const c = await open(t)
  assert.equal(new URL(c.url).port, new URL(b.url).port)
  assert.notEqual(nameOf(c.url), name)
})

/** Runs a program that uses the helper, and returns its container once it prints a line. */
async function program(body: string) {
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `import { postgres } from ${JSON.stringify(helper)}
      const db = await postgres()
      console.log(new URL(db.url).port)
      ${body}`,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const exit: Promise<unknown[]> = once(child, 'close')
  let port = ''
  for await (const line of createInterface({ input: child.stdout })) {
    port = line
    break
  }
  const { stdout } = await run('docker', ['ps', '--quiet', '--filter', `publish=${port}`])
  assert.match(stdout, /^\w+\n$/, 'one container serves the port')
  return { child, exit, container: stdout.trim() }
}
async function exists(container: string) {
  const { stdout } = await run('docker', ['ps', '--all', '--quiet', '--filter', `id=${container}`])
  return stdout !== ''
}

test('a program that closes its database leaves no container behind when it ends', async () => {
  const { exit, container } = await program(`await new Promise((r) => setTimeout(r, 1000))
    await db.close()`)
  assert.deepEqual(await exit, [0, null])
  assert.equal(await exists(container), false)
})

for (const [how, body, expected] of [
  ['is killed', 'setInterval(() => {}, 1000)', [null, 'SIGKILL']],
  ['forgets to close', 'await new Promise((r) => setTimeout(r, 1000))', [0, null]],
] as const)
  test(`the container goes away when a program ${how}`, async () => {
    const { child, exit, container } = await program(body)
    if (how === 'is killed') child.kill('SIGKILL')
    assert.deepEqual(await exit, expected)
    const deadline = Date.now() + 20_000
    while (await exists(container)) {
      assert.ok(Date.now() < deadline, 'The container outlived its program')
      await sleep(100)
    }
  })
