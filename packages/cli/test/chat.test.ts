import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { json, text } from 'node:stream/consumers'
import { test, type TestContext } from 'node:test'

const entry = resolve(import.meta.dirname, '../src/index.ts')

type Event = { turn: string; kind: string; text: string; run?: string; private_request?: string }
type Received = { operation: string; input: unknown; headers: IncomingHttpHeaders }

/** A scripted server that keeps one conversation. It implements none of the real rules. */
async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'dipper-chat-'))
  const handle = randomBytes(24).toString('hex')
  const secret = randomBytes(24).toString('hex')
  const conversation = randomUUID()
  const receipts = new Map<string, unknown>()
  const received: Received[] = []
  const now = {
    turn: 'turn-1',
    state: 'running',
    reason: null as string | null,
    events: [] as Event[],
    partial: '',
    waiting: [] as string[],
  }
  const script = { loseReply: false, refuse: undefined as object | undefined }
  const server = createServer((request, response) => {
    void (async () => {
      const input: unknown = await json(request)
      const operation = request.url?.split('/').at(-1) ?? ''
      const answer = (status: number, body: object) =>
        response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
      if (operation === 'login') {
        assert.deepEqual(input, { email: 'sam@example.com', password: secret })
        return answer(200, { handle, person: { name: 'Sam' } })
      }
      assert.equal(request.headers.authorization, 'Bearer ' + handle)
      received.push({ operation, input, headers: request.headers })
      if (operation === 'conversation.show')
        return answer(200, {
          ok: true,
          trace: 'trace-1',
          result: { conversation, owner: 'sam', agent: 'helper', ...now },
        })
      if (operation === 'warehouse.compare')
        return answer(200, { ok: true, trace: randomUUID(), result: { test: true } })
      if (script.refuse) return answer(403, script.refuse)
      const key = String(request.headers['idempotency-key'])
      if (!receipts.has(key)) {
        assert.ok(typeof input === 'object' && input !== null && 'message' in input)
        now.events.push({ turn: now.turn, kind: 'person', text: String(input.message) })
        receipts.set(key, {
          conversation,
          turn: now.turn,
          ...('include_position' in input && {
            position: now.events.filter((e) => e.kind === 'person').length,
          }),
        })
      }
      if (script.loseReply) return request.socket.destroy()
      return answer(200, { ok: true, trace: 'trace-1', result: receipts.get(key) })
    })().catch(() => request.socket.destroy())
  })
  const listen = async (port: number) => {
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
  }
  const stop = async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
  await listen(0)
  const { port } = server.address() as AddressInfo // oxlint-disable-line typescript/no-unsafe-type-assertion -- a TCP server always has one

  function dipper(args: string[], input = '') {
    const child = spawn(process.execPath, [entry, ...args], {
      env: {
        PATH: process.env['PATH'],
        DIPPER_HOME: home,
        DIPPER_URL: 'http://127.0.0.1:' + port,
      },
      timeout: 15000,
    })
    let stdout = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk))
    const stderr = text(child.stderr)
    const closed: Promise<unknown[]> = once(child, 'close')
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    return {
      child,
      async prints(expected: string) {
        while (!stdout.includes(expected)) {
          assert.equal(child.exitCode, null, 'Exited before printing ' + expected)
          await once(child.stdout, 'data')
        }
      },
      async done() {
        const [code] = await closed
        return { code, stdout, lines: parse(stdout), errors: parse(await stderr) }
      },
    }
  }
  t.after(async () => {
    if (server.listening) await stop()
    await rm(home, { recursive: true })
  })
  const signIn = await dipper(
    ['login', 'sam@example.com', '--password-stdin'],
    secret + '\n',
  ).done()
  assert.equal(signIn.code, 0)
  const sends = () => received.filter(({ operation }) => operation !== 'conversation.show')
  return { conversation, now, script, received, sends, dipper, stop, start: () => listen(port) }
}

function parse(output: string) {
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const value: unknown = JSON.parse(line)
      assert.ok(typeof value === 'object' && value !== null)
      return value as Record<string, unknown> // oxlint-disable-line typescript/no-unsafe-type-assertion -- narrowed to an object above
    })
}

test('a correction cannot silently borrow an earlier private read or its opt-in', async (t) => {
  const { conversation, now, dipper, sends } = await fixture(t)
  const receipt = (text: string) => ({
    turn: now.turn,
    kind: 'tool',
    text,
    private_request: randomUUID(),
  })
  const earlier = receipt('first plan')
  const args = [
    'chat',
    '--conversation',
    conversation,
    '--private-warehouse',
    'sandbox',
    '--message',
    'Compare orders',
  ]
  const first = dipper(args)
  await first.prints('"sent"')
  now.events.push(earlier)
  await first.prints('first plan')
  const correction = dipper([
    'chat',
    '--conversation',
    conversation,
    '--message',
    'Stop, no comparison.',
  ])
  await correction.prints('"sent"')
  now.state = 'answered'
  assert.equal((await correction.done()).code, 0)
  const end = await first.done()
  assert.equal(end.code, 1)
  assert.match(JSON.stringify(end.errors), /no_plan/)
  const compares = () => sends().filter((q) => q.operation === 'warehouse.compare')
  assert.deepEqual(compares(), [])
  // Even identical text in another terminal is a different message. Both
  // opt in but only the later author should receive the later answer.
  now.state = 'running'
  const superseded = dipper(args)
  await superseded.prints('"sent"')
  const last = dipper(args)
  await last.prints('"sent"')
  const latest = receipt('a different plan')
  now.events.push(latest)
  now.state = 'answered'
  assert.equal((await superseded.done()).code, 1)
  assert.equal((await last.done()).code, 0)
  assert.deepEqual(
    compares().map((q) => q.input),
    [{ connection: 'sandbox', request: latest.private_request }],
  )
  assert.equal(compares()[0]?.headers['dipper-effect-limit'], 'read')
})

test('shows a correction from another terminal and replaces text without running its terminal codes', async (t) => {
  const { conversation, now, received, sends, dipper } = await fixture(t)
  // Clear screen, C1 CSI, DEL, right-to-left override, a line separator and an invisible tag.
  const hostile = 'Hi \u001b[2J\u009b31m\u007f\u202e\u2028\u{e0041}\n{"type":"state"}'
  now.partial = 'Hi'
  const first = dipper(
    ['chat', '--key', 'start-1', '--effect-limit', 'write'],
    'Refund it\nplease\n',
  )
  await first.prints('"partial"')
  now.partial = hostile
  await first.prints('u001b')

  const second = dipper(['chat', '--conversation', conversation, '--message', 'Only $5'])
  await first.prints('Only $5')
  now.partial = 'Refunding'
  await first.prints('"replace"')
  now.events.push({ turn: 'turn-1', kind: 'tool', text: 'refund', run: 'run-1' })
  now.events.push({ turn: 'turn-1', kind: 'assistant', text: 'Refunded $5' })
  Object.assign(now, { partial: '', state: 'answered' })

  const done = await first.done()
  assert.equal(done.code, 0)
  assert.doesNotMatch(done.stdout, /[^\n\P{Cc}]|\p{Cf}|\u2028/u)
  assert.partialDeepStrictEqual(done.lines, [
    { type: 'sent', conversation, turn: 'turn-1', key: 'start-1' },
    { type: 'event', turn: 'turn-1', kind: 'person', text: 'Refund it\nplease' },
    { type: 'partial', turn: 'turn-1', text: 'Hi' },
    { type: 'state', state: 'running' },
    { type: 'partial', turn: 'turn-1', text: hostile.slice(2) },
    { type: 'event', turn: 'turn-1', kind: 'person', text: 'Only $5' },
    { type: 'replace', turn: 'turn-1', text: 'Refunding' },
    { type: 'event', turn: 'turn-1', kind: 'tool', text: 'refund', run: 'run-1' },
    { type: 'event', turn: 'turn-1', kind: 'assistant', text: 'Refunded $5' },
    { type: 'state', conversation, turn: 'turn-1', state: 'answered', reason: null, waiting: [] },
  ])
  assert.equal(done.lines.length, 10)
  assert.equal((await second.done()).code, 0)

  assert.deepEqual(
    sends().map(({ operation, input }) => ({ operation, input })),
    [
      { operation: 'conversation.start', input: { agent: 'helper', message: 'Refund it\nplease' } },
      { operation: 'conversation.message', input: { conversation, message: 'Only $5' } },
    ],
  )
  assert.equal(sends()[0]?.headers['idempotency-key'], 'start-1')
  assert.equal(sends()[0]?.headers['dipper-effect-limit'], 'write')
  for (const { operation, headers } of received)
    if (operation === 'conversation.show') {
      assert.equal(headers['idempotency-key'], undefined)
      assert.equal(headers['dipper-effect-limit'], 'read')
    }
})

test('stops for an approval unless asked to follow, and skips earlier history after a send', async (t) => {
  const { conversation, now, sends, dipper } = await fixture(t)
  now.events.push({ turn: 'turn-0', kind: 'person', text: 'Earlier' })
  Object.assign(now, { state: 'waiting', reason: 'approval', waiting: ['request/1'] })
  const stopped = await dipper([
    'chat',
    '--conversation',
    conversation,
    '--message',
    'Go on',
  ]).done()
  assert.equal(stopped.code, 0)
  assert.deepEqual(
    stopped.lines.map(({ type, text }) => [type, text]),
    [
      ['sent', undefined],
      ['event', 'Go on'],
      ['state', undefined],
    ],
  )
  const last = stopped.lines.at(-1)
  assert.partialDeepStrictEqual(last, {
    state: 'waiting',
    reason: 'approval',
    waiting: ['request/1'],
  })
  assert.match(String(last?.['next']), new RegExp('inbox list.*--conversation ' + conversation))

  const following = dipper(['chat', '--conversation', conversation, '--follow'])
  await following.prints('"waiting"')
  now.events.push({ turn: 'turn-1', kind: 'assistant', text: 'Approved and done' })
  Object.assign(now, { state: 'answered', reason: null, waiting: [] })
  const followed = await following.done()
  assert.equal(followed.code, 0)
  assert.deepEqual(
    followed.lines.map(({ type, text, state }) => text ?? state ?? type),
    ['Earlier', 'Go on', 'waiting', 'Approved and done', 'answered'],
  )
  assert.equal(sends().length, 1)
})

test('never resends after a lost reply or a restart, and says how to continue', async (t) => {
  const { conversation, now, script, received, sends, dipper, stop, start } = await fixture(t)
  script.loseReply = true
  const lost = await dipper(['chat', '--message', 'Refund it']).done()
  assert.equal(lost.code, 1)
  assert.equal(lost.stdout, '')
  assert.equal(received.length, 1)
  const key = lost.errors[0]?.['key']
  assert.ok(typeof key === 'string')
  assert.deepEqual(lost.errors[0], { type: 'sending', key })
  assert.partialDeepStrictEqual(lost.errors.at(-1), { ok: false, code: 'unconfirmed', key })

  script.loseReply = false
  now.partial = 'Half an ans'
  const repeated = dipper(['chat', '--message', 'Refund it', '--key', key])
  await repeated.prints('Half an ans')
  await stop()
  const cut = await repeated.done()
  assert.equal(cut.code, 1)
  assert.partialDeepStrictEqual(cut.errors.at(-1), {
    code: 'disconnected',
    next: 'Continue with: dipper chat --conversation ' + conversation,
  })
  assert.equal(now.events.length, 1)

  const before = sends().length
  await start()
  const resumed = dipper(['chat', '--conversation', conversation])
  await resumed.prints('Half an ans')
  now.partial = ''
  await resumed.prints('"replace"')
  Object.assign(now, { state: 'failed', reason: 'The model is unavailable' })
  const failed = await resumed.done()
  assert.equal(failed.code, 1)
  assert.partialDeepStrictEqual(failed.lines.at(-1), {
    state: 'failed',
    reason: 'The model is unavailable',
  })
  assert.equal(sends().length, before)
})

test('Ctrl+C only stops watching, and refused or malformed requests print no stream', async (t) => {
  const { conversation, now, script, received, sends, dipper } = await fixture(t)
  const watching = dipper(['chat', '--conversation', conversation])
  await watching.prints('"running"')
  watching.child.kill('SIGINT')
  const interrupted = await watching.done()
  assert.equal(interrupted.code, 130)
  assert.partialDeepStrictEqual(interrupted.errors, [
    {
      code: 'interrupted',
      next: 'Continue with: dipper chat --conversation ' + conversation,
    },
  ])
  assert.equal(sends().length, 0)

  script.refuse = { ok: false, code: 'forbidden', message: 'No access \u009b2J', trace: 'trace-2' }
  const refused = await dipper(['chat', '--agent', 'other', '--message', 'Hi']).done()
  assert.equal(refused.code, 1)
  assert.equal(refused.stdout, '')
  assert.partialDeepStrictEqual(refused.errors.at(-1), {
    code: 'forbidden',
    message: 'No access \u009b2J',
    trace: 'trace-2',
  })

  const before = received.length
  for (const args of [
    ['chat', '--message', ' '],
    ['chat', '--conversation', 'not-an-id'],
    ['chat', '--conversation', conversation, '--agent', 'helper'],
    ['chat', '--conversation', conversation, '--key', 'unused'],
    ['chat', '--message', 'Hi', '--key', 'bad key'],
    ['chat', '--message', 'Hi', '--effect-limit', 'none'],
    ['chat', '--message', 'Hi', '--input', '{}'],
    ['status', '--message', 'Hi'],
  ]) {
    const wrong = await dipper(args).done()
    assert.equal(wrong.code, 1, args.join(' '))
    assert.partialDeepStrictEqual(wrong.errors, [{ code: 'usage' }])
  }
  assert.equal(received.length, before)
  assert.equal(now.events.length, 0)
})
