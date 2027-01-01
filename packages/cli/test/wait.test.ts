import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { json, text } from 'node:stream/consumers'
import { test, type TestContext } from 'node:test'

const entry = resolve(import.meta.dirname, '../src/index.ts')
const handle = 'synthetic-session-handle'
const run = randomUUID()
const secret = 'private-order-note'

type Reply = { status?: number; body: unknown } | 'drop' | 'hang'
const shown = (state: string, more: object = {}): Reply => ({
  body: {
    ok: true,
    trace: randomUUID(),
    result: { run, state, reason: null, decisions: [], intent: { input: secret }, ...more },
  },
})

/** Answers each check with the next scripted reply, then repeats the last. */
async function fixture(t: TestContext, ...replies: Reply[]) {
  const received: { url: string | undefined; input: unknown; headers: IncomingHttpHeaders }[] = []
  const server = createServer((request, response) => {
    void json(request).then((input) => {
      const reply = replies[Math.min(received.length, replies.length - 1)]
      received.push({ url: request.url, input, headers: request.headers })
      server.emit('check')
      if (reply === undefined || reply === 'drop') request.socket.destroy()
      else if (reply !== 'hang')
        response.writeHead(reply.status ?? 200).end(JSON.stringify(reply.body))
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo // oxlint-disable-line typescript/no-unsafe-type-assertion -- a TCP server always has one
  const home = await mkdtemp(join(tmpdir(), 'dipper-wait-'))
  await writeFile(join(home, 'local-' + port + '.session'), handle, { mode: 0o600 })
  t.after(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
    await rm(home, { recursive: true })
  })
  function start(args: string[] = [], input = JSON.stringify({ run })) {
    const child = spawn(process.execPath, [entry, 'run', 'wait', '--input', input, ...args], {
      env: {
        PATH: process.env['PATH'],
        DIPPER_HOME: home,
        DIPPER_URL: 'http://127.0.0.1:' + port,
      },
      timeout: 20000,
    })
    child.stdin.end()
    const done = Promise.all([text(child.stdout), text(child.stderr), once(child, 'close')]).then(
      ([stdout, stderr]) => {
        assert.ok(!(stdout + stderr).includes(secret), 'Printed private run details')
        const printed: unknown = JSON.parse(stdout || stderr)
        return { code: child.exitCode, stdout, stderr, printed }
      },
    )
    return { child, done }
  }
  return {
    received,
    server,
    start,
    wait: (...args: Parameters<typeof start>) => start(...args).done,
  }
}

test('waits through queued and running with read-only checks, then reports success', async (t) => {
  const f = await fixture(t, shown('queued'), shown('running'), shown('succeeded'))
  const done = await f.wait()
  assert.equal(done.code, 0)
  assert.equal(done.stderr, '')
  assert.partialDeepStrictEqual(done.printed, { ok: true, result: { run, state: 'succeeded' } })
  assert.equal(f.received.length, 3)
  for (const { url, input, headers } of f.received) {
    assert.equal(url, '/v1/operations/run.show')
    assert.deepEqual(input, { run })
    assert.equal(headers['dipper-effect-limit'], 'read')
    assert.equal(headers['idempotency-key'], undefined)
  }
})

test('stops at once, without success, when a person is needed or the run ended badly', async (t) => {
  const pending = [{ state: 'approved' }, { state: 'pending' }]
  const stops: [string, object][] = [
    ['waiting', { reason: 'approval', decisions: pending }],
    ['waiting', { reason: 'input', information: { state: 'pending' } }],
    ['needs_review', { reason: 'overlap' }],
    ['failed', { reason: 'forbidden' }],
    ['canceled', { reason: 'canceled' }],
  ]
  for (const [state, more] of stops) {
    const f = await fixture(t, shown(state, more))
    const done = await f.wait()
    assert.equal(done.code, 1, state)
    assert.equal(done.stderr, '')
    const reason = 'reason' in more ? more.reason : undefined
    assert.partialDeepStrictEqual(done.printed, { ok: true, result: { run, state, reason } })
    assert.equal(f.received.length, 1)
  }
})

test('a hold can clear on its own, or stay held until timeout', async (t) => {
  const held = shown('waiting', { reason: 'held', held_by: randomUUID() })
  const transient = await fixture(t, held, shown('succeeded'))
  const blocked = await fixture(t, held)
  const [done, stuck] = await Promise.all([transient.wait(), blocked.wait(['--timeout', '1'])])
  assert.equal(done.code, 0)
  assert.equal(transient.received.length, 2)
  assert.equal(stuck.code, 1)
  assert.equal(stuck.stdout, '')
  assert.partialDeepStrictEqual(stuck.printed, {
    ok: false,
    code: 'timeout',
    run,
    last_state: 'waiting',
    last_reason: 'held',
  })
})

test('keeps waiting after an answer until the worker continues the run', async (t) => {
  const f = await fixture(
    t,
    shown('waiting', { reason: 'approval', decisions: [{ state: 'approved' }] }),
    shown('waiting', { reason: 'input', information: { state: 'answered' } }),
    shown('succeeded'),
  )
  assert.equal((await f.wait()).code, 0)
  assert.equal(f.received.length, 3)
})

test('never retries a refusal, a lost reply or one it cannot trust', async (t) => {
  const forbidden = { ok: false, code: 'forbidden', message: 'No.\u009b', trace: 'trace-1' }
  const cases: [Reply, string][] = [
    [{ status: 403, body: { ...forbidden, note: secret } }, 'forbidden'],
    [{ status: 503, body: { code: 'unavailable' } }, 'unavailable'],
    ['drop', 'disconnected'],
    [shown(secret), 'disconnected'],
    [shown('succeeded', { run: randomUUID() }), 'disconnected'],
    [{ body: { ok: true } }, 'disconnected'],
  ]
  for (const [reply, code] of cases) {
    const f = await fixture(t, shown('running'), reply, shown('succeeded'))
    const done = await f.wait()
    assert.equal(done.code, 1, code)
    assert.equal(done.stdout, '')
    assert.ok(!done.stderr.includes('\u009b'))
    assert.partialDeepStrictEqual(done.printed, { ok: false, code, run, last_state: 'running' })
    assert.equal(f.received.length, 2, code)
  }
})

test('a timeout ends the wait for a slow run or silent server, with backoff', async (t) => {
  const slow = await fixture(t, shown('running'))
  const silent = await fixture(t, 'hang')
  const [late, unanswered] = await Promise.all([
    slow.wait(['--timeout', '3']),
    silent.wait(['--timeout', '1']),
  ])
  for (const [done, last_state] of [
    [late, 'running'],
    [unanswered, null],
  ] as const) {
    assert.equal(done.code, 1)
    assert.equal(done.stdout, '')
    assert.partialDeepStrictEqual(done.printed, { ok: false, code: 'timeout', run, last_state })
  }
  // At 0, 0.5 and 1.5 seconds. The next would be at 3.5.
  assert.ok(slow.received.length >= 2 && slow.received.length <= 3)
  assert.equal(silent.received.length, 1)
})

test('Ctrl+C stops the wait, between checks or during one, without canceling', async (t) => {
  for (const reply of [shown('running'), 'hang'] as const) {
    const f = await fixture(t, shown('running'), reply)
    const waiting = f.start()
    while (f.received.length < 2) await once(f.server, 'check')
    waiting.child.kill('SIGINT')
    const done = await waiting.done
    assert.equal(done.code, 130)
    assert.equal(done.stdout, '')
    assert.partialDeepStrictEqual(done.printed, { code: 'interrupted', last_state: 'running' })
    assert.ok(f.received.every(({ url }) => url === '/v1/operations/run.show'))
  }
})

test('refuses bad input before contacting the server and does not repeat it', async (t) => {
  const f = await fixture(t, shown('succeeded'))
  const bad: [string[], string, string][] = [
    [[], '{}', 'invalid_input'],
    [[], JSON.stringify({ run: secret }), 'invalid_input'],
    [[], JSON.stringify({ run, note: secret }), 'invalid_input'],
    [[], secret, 'invalid_input'],
    ...['0', '1.5', '3601', '1e3', secret].map((timeout): [string[], string, string] => [
      ['--timeout', timeout],
      JSON.stringify({ run }),
      'usage',
    ]),
    [['--key', 'key-1'], JSON.stringify({ run }), 'usage'],
    [['--effect-limit', secret], JSON.stringify({ run }), 'usage'],
  ]
  for (const [args, input, code] of bad) {
    const done = await f.wait(args, input)
    assert.equal(done.code, 1)
    assert.partialDeepStrictEqual(done.printed, { ok: false, code })
  }
  assert.equal(f.received.length, 0)
})
