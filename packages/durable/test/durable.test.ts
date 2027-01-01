import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'
import { postgres } from '../../../test/support/postgres.ts'
import { type Advance, type Durable, launch } from '../src/index.ts'

let server: Awaited<ReturnType<typeof postgres>>
let db: pg.Pool
let url: string
let durable: Durable | undefined

const open = async (advance: Advance, turn?: Advance) =>
  (durable = await launch(url, advance, turn))
type Kind = 'run' | 'turn'
const kinds: Kind[] = ['run', 'turn']
const done: Advance = () => Promise.resolve({ done: true })
/** Fails the test if the other kind's callback is used. */
const openOnly = (kind: Kind, advance: Advance) => {
  const wrong: Advance = () => assert.fail('The wrong callback was called')
  return kind === 'run' ? open(advance, wrong) : open(wrong, advance)
}
const close = async () => {
  await durable?.stop()
  durable = undefined
}

before(async () => {
  server = await postgres()
  url = server.url
  db = new pg.Pool({ connectionString: url })
  await db.query('create table calls (id bigserial primary key, run uuid not null)')
})
beforeEach(close)
after(async () => {
  try {
    await close()
    await db.end()
  } finally {
    await server.close()
  }
})

async function until(check: () => boolean | Promise<boolean>, what: string) {
  const deadline = Date.now() + 30_000
  while (!(await check())) {
    assert.ok(Date.now() < deadline, `Timed out waiting until ${what}`)
    await sleep(20)
  }
}
async function status(id: string, kind: Kind = 'run') {
  const { rows } = await db.query<{ status: string }>(
    'select status from dbos.workflow_status where workflow_uuid = $1',
    [`${kind}-${id}`],
  )
  return rows[0]?.status
}
const finished = (id: string, kind: Kind = 'run') =>
  until(async () => (await status(id, kind)) === 'SUCCESS', `the ${kind} ends`)
/** Runs are waiting once DBOS has saved the deadline of their wait. */
const waiting = (ids: string[], waits = 1, kind: Kind = 'run') =>
  until(async () => {
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from dbos.operation_outputs
       where function_name = 'DBOS.sleep' and workflow_uuid = any($1)`,
      [ids.map((id) => `${kind}-${id}`)],
    )
    return rows[0]?.n === ids.length * waits
  }, `every ${kind} is waiting`)

for (const kind of kinds) {
  test(`a ${kind} whose server died before its step was recorded is advanced again`, async () => {
    const id = randomUUID()
    const child = spawn(process.execPath, [join(import.meta.dirname, 'crash.ts'), id, kind], {
      env: { ...process.env, TEST_DATABASE_URL: url },
      stdio: 'inherit',
    })
    await once(child, 'exit')
    assert.equal(child.signalCode, 'SIGKILL')
    const calls = await db.query('select 1 from calls where run = $1', [id])
    assert.equal(calls.rowCount, 1)
    assert.equal(await status(id, kind), 'PENDING')

    const seen: string[] = []
    await openOnly(kind, (run) => {
      seen.push(run)
      return Promise.resolve({ done: true })
    })
    await finished(id, kind)
    assert.deepEqual(seen, [id])
  })
}

test('a wake that arrives while advance is running is not lost', async () => {
  const id = randomUUID()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let calls = 0
  const d = await open(async () => {
    if (++calls > 1) return { done: true }
    entered.resolve()
    await release.promise
    return { done: false }
  })
  await d.start(id)
  await entered.promise
  await d.wake(id, 'wake-1')
  release.resolve()
  await finished(id)
  assert.equal(calls, 2)
})

test('repeated starts and wakes have no further effect', async () => {
  const id = randomUUID()
  let calls = 0
  const d = await open(() => Promise.resolve(++calls < 3 ? { done: false } : { done: true }))
  await Promise.all([d.start(id), d.start(id), d.start(id)])
  await waiting([id])
  await d.wake(id, '1')
  await waiting([id], 2)
  await d.wake(id, '1')
  await sleep(500)
  assert.equal(calls, 2)
  await d.wake(id, '2')
  await finished(id)
  await d.start(id)
  await d.wake(id, '2')
  await sleep(300)
  assert.equal(calls, 3)
})

test('a wait keeps its deadline across a restart, and saved steps do not repeat', async () => {
  const id = randomUUID()
  const wakeAt = Date.now() + 2_500
  const first = await open(() => Promise.resolve({ done: false, wakeAt }))
  await first.start(id)
  await waiting([id])
  await close()

  const calledAt: number[] = []
  await open(() => {
    calledAt.push(Date.now())
    return Promise.resolve({ done: true })
  })
  await finished(id)
  assert.equal(calledAt.length, 1)
  assert.ok((calledAt[0] ?? 0) >= wakeAt)
})

for (const kind of kinds) {
  test(`a failing ${kind} is retried, and its error is not stored or logged`, async (t) => {
    const secret = `secret-${randomUUID()}`
    const id = randomUUID()
    const output: unknown[] = []
    for (const stream of [process.stdout, process.stderr]) {
      const write = stream.write.bind(stream)
      t.mock.method(stream, 'write', (chunk: string | Uint8Array) => {
        output.push(chunk)
        return write(chunk)
      })
    }
    let calls = 0
    const d = await openOnly(kind, () => {
      if (++calls === 1) throw new Error(secret)
      if (calls === 2) return Promise.resolve({ done: false, wakeAt: Number.NaN })
      return Promise.resolve({ done: true })
    })
    await (kind === 'run' ? d.start(id) : d.startTurn(id))
    await finished(id, kind)
    assert.equal(calls, 3)
    assert.ok(!output.map(String).join('').includes(secret))

    const { rows } = await db.query<{ name: string }>(
      `select quote_ident(table_name) as name from information_schema.tables
     where table_schema = 'dbos' and table_type = 'BASE TABLE'`,
    )
    assert.ok(rows.length > 0)
    for (const { name } of rows) {
      const found = await db.query(`select 1 from dbos.${name} t where t::text like $1`, [
        `%${secret}%`,
      ])
      assert.equal(found.rowCount, 0, `${name} contains the error`)
    }
  })
}

test('stop waits for advance, and starts nothing afterwards', async () => {
  const id = randomUUID()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let returned = false
  const d = await open(async () => {
    entered.resolve()
    await release.promise
    returned = true
    return { done: false, wakeAt: 0 }
  })
  await d.start(id)
  await entered.promise
  let stopped = false
  const stopping = d.stop().then(() => (stopped = true))
  await sleep(300)
  assert.equal(stopped, false)
  await assert.rejects(d.start(randomUUID()), /stopped/)
  release.resolve()
  await stopping
  assert.equal(returned, true)

  await open(() => Promise.resolve({ done: true }))
  await finished(id)
})

test('waiting runs survive stops and more restarts than DBOS allows by default', async () => {
  const ids = Array.from({ length: 200 }, () => randomUUID())
  const d = await open(() => Promise.resolve({ done: false }))
  await Promise.all(ids.map((id) => d.start(id)))
  await waiting(ids)
  await db.query(
    `update dbos.workflow_status set recovery_attempts = 1000 where status = 'PENDING'`,
  )
  // Stop while every wait is being woken, when DBOS is most likely to fail one.
  const wakes = Promise.all(ids.map((id) => d.wake(id, 'during-stop')))
  await close()
  await wakes

  const again = await open(() => Promise.resolve({ done: true }))
  // DBOS is not listening for wakes yet, and would only find these at its next check, 10 seconds on.
  await sleep(500)
  await Promise.all(ids.map((id) => again.wake(id, 'after-stop')))
  await until(async () => {
    const states = await Promise.all(ids.map((id) => status(id)))
    return states.every((state) => state === 'SUCCESS')
  }, 'every run ends')
})

test('a database error pauses a run until the next launch instead of ending it', async () => {
  const id = randomUUID()
  const d = await open(() => Promise.resolve({ done: false }))
  await d.start(id)
  await waiting([id])
  const warned = Promise.withResolvers<Error>()
  process.once('warning', warned.resolve)
  await db.query('alter table dbos.operation_outputs rename to hidden')
  try {
    await d.wake(id, '1')
    assert.match((await warned.promise).message, new RegExp(`^Run ${id} is paused`))
  } finally {
    await db.query('alter table dbos.hidden rename to operation_outputs')
  }
  assert.equal(await status(id), 'PENDING')
  await close()
  await open(() => Promise.resolve({ done: true }))
  await finished(id)
})

test('errors reveal nothing about the connection, and a failed launch can be retried', async () => {
  const wrong = new URL(url)
  wrong.password = 'wrong-password'
  const advance: Advance = () => Promise.resolve({ done: true })
  const error: unknown = await launch(wrong.href, advance).catch((e: unknown) => e)
  assert.ok(error instanceof Error)
  assert.equal(error.message, 'Could not launch durable runs (28P01)')
  assert.equal(error.cause, undefined)
  await assert.rejects(launch('not a url', advance), /^Error: Could not launch durable runs/)

  const d = await open(advance)
  await assert.rejects(launch(url, advance), /already launched/)
  await assert.rejects(d.wake(randomUUID(), '1'), { message: 'Could not wake the run' })
  await assert.rejects(d.start('customer@example.com'), /must be a UUID/)
  await assert.rejects(d.wake(randomUUID(), ''), /not valid/)
})

test('a turn takes its next step immediately, and keeps wakes that arrive meanwhile', async () => {
  const id = randomUUID()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let calls = 0
  const d = await open(done, async () => {
    calls++
    if (calls === 4) {
      entered.resolve()
      await release.promise
      return { done: false }
    }
    return calls < 6 ? { done: false, wakeAt: 0 } : { done: true }
  })
  await d.startTurn(id)
  await entered.promise
  const { rowCount } = await db.query(
    `select 1 from dbos.operation_outputs
     where function_name = 'DBOS.sleep' and workflow_uuid = $1`,
    [`turn-${id}`],
  )
  assert.equal(rowCount, 0)
  await d.wakeTurn(id, 'correction')
  release.resolve()
  await finished(id, 'turn')
  assert.equal(calls, 6)
})

test('a stop between immediate steps repeats no saved step and loses none', async () => {
  const id = randomUUID()
  let calls = 0
  const step: Advance = () =>
    Promise.resolve(++calls < 200 ? { done: false, wakeAt: 0 } : { done: true })
  const d = await open(done, step)
  await d.startTurn(id)
  await until(() => calls > 5, 'the turn is under way')
  await close()
  const atStop = calls
  assert.ok(atStop < 200)
  await sleep(300)
  assert.equal(calls, atStop)
  await assert.rejects(d.startTurn(randomUUID()), /stopped/)
  await assert.rejects(d.wakeTurn(id, '1'), /stopped/)

  await open(done, step)
  await finished(id, 'turn')
  assert.equal(calls, 200)
})

test('a run and a turn with the same ID start, wake and resume independently', async () => {
  const id = randomUUID()
  const calls = { run: 0, turn: 0 }
  const wait =
    (kind: Kind): Advance =>
    () => {
      calls[kind]++
      return Promise.resolve({ done: false })
    }
  const first = await open(wait('run'), wait('turn'))
  await Promise.all([first.start(id), first.startTurn(id), first.startTurn(id)])
  await Promise.all([waiting([id]), waiting([id], 1, 'turn')])
  await first.wakeTurn(id, 'same')
  await waiting([id], 2, 'turn')
  await first.wakeTurn(id, 'same')
  await sleep(500)
  assert.deepEqual(calls, { run: 1, turn: 2 })
  await first.wake(id, 'same')
  await waiting([id], 2)
  assert.deepEqual(calls, { run: 2, turn: 2 })
  await close()

  const again = await open(wait('run'), done)
  // Neither a restart nor a delivery from before it wakes the turn.
  await until(async () => (await status(id, 'turn')) === 'PENDING', 'the turn resumes')
  await again.wakeTurn(id, 'same')
  await sleep(500)
  assert.equal(await status(id, 'turn'), 'PENDING')
  await again.wakeTurn(id, 'new')
  await finished(id, 'turn')
  assert.equal(await status(id), 'PENDING')
  assert.deepEqual(calls, { run: 2, turn: 2 })
  await close()

  const last = await open(done, done)
  await last.wake(id, 'new')
  await finished(id)
})

test('without a turn callback, new turns are refused and unfinished ones stay paused', async () => {
  const id = randomUUID()
  const refused = randomUUID()
  const first = await open(done, () => Promise.resolve({ done: false }))
  await first.startTurn(id)
  await waiting([id], 1, 'turn')
  await close()

  let warning = ''
  process.once('warning', (error) => (warning = error.message))
  const without = await open(done)
  await until(() => warning !== '', 'the turn is paused')
  assert.match(warning, new RegExp(`^Turn ${id} is paused`))
  await assert.rejects(without.startTurn(refused), {
    message: 'This launch cannot advance a turn',
  })
  assert.equal(await status(refused, 'turn'), undefined)
  // The delivery is kept for a launch that can use it, and runs carry on.
  await without.wakeTurn(id, 'while-paused')
  await without.start(id)
  await finished(id)
  assert.equal(await status(id, 'turn'), 'PENDING')
  await close()

  await open(done, done)
  await finished(id, 'turn')
})
