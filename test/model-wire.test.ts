import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { request as httpsRequest } from 'node:https'
import { connect } from 'node:net'
import { text } from 'node:stream/consumers'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  ModelError,
  provider,
  type Message,
  type ModelReply,
  type ModelRequest,
} from '../packages/model/src/index.ts'
import { reasoning, scripted, type Scripted } from './support/model.ts'

const tool = (name: string): ModelRequest['tools'][number] => ({
  name,
  description: 'Looks something up.',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
})
const ask = (...messages: Message[]): ModelRequest => ({
  sessionId: 'conversation-1',
  system: 'Answer briefly.',
  tools: [tool('order_lookup'), tool('refund_lookup')],
  messages: [{ role: 'user', text: 'Find order 1042', timestamp: 1 }, ...messages],
})
const results = (reply: ModelReply): Message[] => [
  { role: 'assistant', reply },
  ...reply.calls.map(({ id, name }, at) => ({
    role: 'tool' as const,
    name,
    call: id,
    result: `result ${at}`,
    error: false,
    timestamp: 2,
  })),
]
const calls = [
  { id: 'call_a', name: 'order_lookup', args: { id: '1042', city: 'Zürich' } },
  { id: 'call_b', name: 'refund_lookup', args: { id: 'r1' } },
]
const live = () => new AbortController().signal
const ignore = () => {}
const code = (expected: ModelError['code']) => (error: unknown) =>
  error instanceof ModelError && error.code === expected
const history = { openai: 'input', anthropic: 'messages' }

/** Installs the preload in this process too, so the real provider SDK can be called directly. */
async function wire(t: TestContext, name: 'openai' | 'anthropic') {
  const f = await scripted(name)
  t.after(f.close)
  await import(f.preload)
  const entry = f.models['default']
  assert(entry)
  return { ...f, entry, model: provider(entry) }
}

async function until(ready: () => boolean) {
  const deadline = Date.now() + 10_000
  while (!ready()) {
    assert(Date.now() < deadline, 'Timed out waiting for the fixture')
    await delay(5)
  }
}

for (const name of ['openai', 'anthropic'] as const) {
  test(`${name}: scripted text and tool calls arrive through the real SDK`, async (t) => {
    const f = await wire(t, name)
    f.next({ text: 'Looking é 👋 now', calls })
    let heard = ''
    const reply = await f.model(ask(), live(), (part) => (heard += part))
    assert.equal(heard, 'Looking é 👋 now')
    assert.equal(reply.text, heard)
    assert.deepEqual(
      reply.calls.map((call) => ({ ...call, id: call.id.split('|')[0] })),
      calls,
    )
    const { cost, ...tokens } = reply.usage
    assert.deepEqual(tokens, { input: 20, cached: 80, output: 10 })
    assert(cost !== null && cost > 0)
    // Present for replay, absent from everything a person could see.
    assert(String(reply.native).includes(reasoning))
    assert(!JSON.stringify({ ...reply, native: null }).includes(reasoning))

    f.next({ text: '', calls: [{ id: 'call_c', name: 'order_lookup', args: ['1042'] }] })
    const silent = await f.model(ask(), live(), ignore)
    assert.equal(silent.text, '')
    assert.deepEqual(
      silent.calls.map(({ args }) => args),
      [null],
    )
    f.next({ text: 'Done.' })
    assert.deepEqual((await f.model(ask(), live(), ignore)).calls, [])
    assert(!JSON.stringify(f.requests).includes(f.entry.apiKey))
  })

  test(`${name}: each request repeats the last one exactly and adds to it`, async (t) => {
    const f = await wire(t, name)
    const turn = async (messages: Message[], answer: Parameters<Scripted['next']>[0]) => {
      f.next(answer)
      return f.model(ask(...messages), live(), ignore)
    }
    const first = results(await turn([], { text: 'Looking.', calls }))
    const second = [...first, ...results(await turn(first, { text: 'It was paid.' }))]
    await turn([...second, { role: 'user', text: 'Thanks', timestamp: 3 }], { text: 'Bye.' })

    const bodies = f.requests.map((body) => {
      assert(isRecord(body))
      const { [history[name]]: list, ...fixed } = body
      assert(Array.isArray(list))
      return { list: list.map((item) => unmarked(item)), fixed: JSON.stringify(fixed) }
    })
    assert.equal(bodies.length, 3)
    for (const [at, body] of bodies.entries()) {
      const before = bodies[at - 1]
      if (!before) continue
      assert.equal(body.fixed, before.fixed)
      assert.deepEqual(body.list.slice(0, before.list.length), before.list)
      assert(body.list.length > before.list.length)
    }
    const last = JSON.stringify(f.requests[2])
    for (const part of ['result 0', 'result 1', `${reasoning}-1`, `${reasoning}-2`, 'Thanks'])
      assert.equal(last.split(part).length, 2, `${part} must be sent once`)
  })

  test(`${name}: a paused answer waits, and can be finished or cancelled`, async (t) => {
    const f = await wire(t, name)
    f.next({ text: 'Looking now', calls, hold: true })
    let heard = ''
    let finished = false
    const reply = f.model(ask(), live(), (part) => (heard += part))
    void reply.then(() => (finished = true))
    await until(() => heard !== '')
    await delay(50)
    assert.equal(heard, 'Lookin')
    assert.equal(finished, false)
    f.release()
    assert.equal((await reply).calls.length, 2)
    assert.equal(heard, 'Looking now')

    f.next({ text: 'Looking now', calls, hold: true })
    const cancel = new AbortController()
    heard = ''
    const cancelled = f.model(ask(), cancel.signal, (part) => {
      heard += part
      cancel.abort()
    })
    await assert.rejects(cancelled, code('aborted'))
    assert.equal(heard, 'Lookin')
    f.release()

    // The cancelled request used up its answer. A correction gets the next one.
    f.next({ text: 'Corrected.' })
    const corrected = ask({ role: 'user', text: 'I meant 1043', timestamp: 2 })
    assert.equal((await f.model(corrected, live(), ignore)).text, 'Corrected.')
    assert.equal(f.requests.length, 3)
  })

  test(`${name}: an unscripted, unapproved or closed call fails`, async (t) => {
    const f = await wire(t, name)
    await assert.rejects(f.model(ask(), live(), ignore), code('unavailable'))
    assert.equal(f.requests.length, 1)

    const other = provider({ ...f.entry, apiKey: f.entry.apiKey + '0' })
    f.next({ text: 'Never given.' })
    await assert.rejects(other(ask(), live(), ignore), code('authentication'))
    assert.equal(f.requests.length, 1, 'the body must not reach the fixture')

    f.next({ text: 'Looking now', hold: true })
    await f.model(ask(), live(), ignore)
    const held = assert.rejects(f.model(ask(), live(), ignore), code('incomplete'))
    await until(() => f.requests.length === 3)
    await f.close()
    await f.close()
    await held
    await assert.rejects(f.model(ask(), live(), ignore), code('unavailable'))
  })

  test(`${name}: a killed server leaves a request that a new one can repeat`, async (t) => {
    const f = await scripted(name)
    t.after(f.close)
    f.next({ text: 'Looking now', calls, hold: true })
    const first = server(f.preload)
    t.after(() => first.kill('SIGKILL'))
    const output: unknown[] = await once(first.stdout.setEncoding('utf8'), 'data', {
      signal: AbortSignal.timeout(10_000),
    })
    assert.deepEqual(output, ['Lookin'])
    first.kill('SIGKILL')
    await once(first, 'close')
    f.release()

    f.next({ text: 'Looking now' })
    const second = server(f.preload)
    const [stdout, stderr] = await Promise.all([text(second.stdout), text(second.stderr)])
    assert.equal(stderr, '')
    assert.equal(stdout, 'Looking now')
    assert.equal(f.requests.length, 2)
    assert.equal(JSON.stringify(f.requests[1]), JSON.stringify(f.requests[0]))
  })
}

test('nothing connects to another machine, and only the exact address is intercepted', async (t) => {
  const f = await wire(t, 'openai')
  const blocked = /another machine/
  // Reserved for documentation, so nothing would answer even if the guard were broken.
  const outside = '192.0.2.1'
  assert.throws(() => connect(443, outside), blocked)
  assert.throws(() => connect({ host: outside, port: 443 }), blocked)
  assert.throws(() => httpsRequest({ host: outside }).end(), blocked)
  for (const url of [`https://${outside}/`, 'https://api.openai.com.invalid/v1/responses'])
    await assert.rejects(
      fetch(url, { method: 'POST', body: '{}', signal: AbortSignal.timeout(2000) }),
      (error) => error instanceof Error && blocked.test(String(error.cause)),
    )
  const headers = { authorization: `Bearer ${f.entry.apiKey}` }
  const post = (extra: Record<string, string>) =>
    fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: '{}',
    })
  assert.equal((await post({ 'x-api-key': 'another' })).status, 401)
  assert.equal((await post({ authorization: 'Bearer another' })).status, 401)
  assert.equal(f.requests.length, 0)
})

/** Stands in for the platform server: makes one model call and prints the text as it arrives. */
function server(preload: string) {
  const model = JSON.stringify(import.meta.resolve('../packages/model/src/index.ts'))
  const program = `
    import { provider } from ${model}
    const call = provider(JSON.parse(process.env.DIPPER_MODELS).default)
    const signal = new AbortController().signal
    await call(${JSON.stringify(ask())}, signal, (text) => process.stdout.write(text))`
  return spawn(process.execPath, ['--import', preload, '--input-type=module', '--eval', program], {
    env: { PATH: process.env['PATH'] },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15000,
  })
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/**
 * The exact text sent, apart from Anthropic's cache marker. That moves to the newest message, and a
 * marked string is sent as a text block, which Anthropic treats as the same content.
 */
function unmarked(item: unknown): string {
  return JSON.stringify(item, (key, value: unknown) => {
    if (key === 'cache_control') return undefined
    return key === 'content' && typeof value === 'string' ? [{ type: 'text', text: value }] : value
  })
}
