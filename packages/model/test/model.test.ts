import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { inspect } from 'node:util'
import {
  ModelError,
  provider,
  type Message,
  type ModelReply,
  type ModelRequest,
} from '../src/index.ts'

// Nothing here reaches a provider: each test replaces `fetch` and answers with recorded-style streams.
const canary = 'canary-private-text'
const keys = {
  openai: 'sk-test-canary-key',
  anthropic: 'sk-ant-api03-test-canary-key',
  google: 'test-canary-key',
}
const models = {
  openai: 'gpt-6.1-sol',
  anthropic: 'claude-opus-5-5',
  google: 'gemini-3.1-pro-preview',
}
type Name = keyof typeof models
const names: Name[] = ['openai', 'anthropic', 'google']
const make = (name: Name) => provider({ provider: name, model: models[name], apiKey: keys[name] })

const request = (messages: Message[] = []): ModelRequest => ({
  sessionId: 'conversation-1',
  system: 'Answer briefly.',
  tools: [
    {
      name: 'refund_lookup',
      description: 'Finds a refund.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' }, city: { type: 'string' } },
        required: ['id'],
      },
    },
  ],
  messages: [{ role: 'user', text: 'Find refund r1', timestamp: 1 }, ...messages],
})

const sse = (events: object[], named = false) =>
  events
    .map((event) => {
      const type = named && 'type' in event ? `event: ${String(event.type)}\n` : ''
      return `${type}data: ${JSON.stringify(event)}\n\n`
    })
    .join('')

/** Private reasoning, "Looking é now", then refund_lookup({ id: 'r1', city: 'Zürich' }). */
const replies: Record<Name, (args?: string) => string> = {
  openai: (args = '{"id":"r1","city":"Zürich"}') => {
    const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'secret-o' }
    const said = { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed' }
    const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'refund_lookup' }
    return sse([
      { type: 'response.created', response: { id: 'resp_1' } },
      { type: 'response.output_item.added', output_index: 0, item: reasoning },
      { type: 'response.output_item.done', output_index: 0, item: reasoning },
      { type: 'response.output_item.added', output_index: 1, item: { ...said, content: [] } },
      { type: 'response.output_text.delta', output_index: 1, delta: 'Looking é ' },
      { type: 'response.output_text.delta', output_index: 1, delta: 'now' },
      {
        type: 'response.output_item.done',
        output_index: 1,
        item: { ...said, content: [{ type: 'output_text', text: 'Looking é now' }] },
      },
      { type: 'response.output_item.added', output_index: 2, item: { ...call, arguments: '' } },
      {
        type: 'response.function_call_arguments.delta',
        output_index: 2,
        delta: args.slice(0, 7),
      },
      { type: 'response.function_call_arguments.delta', output_index: 2, delta: args.slice(7) },
      { type: 'response.function_call_arguments.done', output_index: 2, arguments: args },
      { type: 'response.output_item.done', output_index: 2, item: { ...call, arguments: args } },
      {
        type: 'response.completed',
        response: {
          id: 'resp_1',
          status: 'completed',
          output: [],
          usage: {
            input_tokens: 100,
            input_tokens_details: { cached_tokens: 80 },
            output_tokens: 10,
            total_tokens: 110,
          },
        },
      },
    ])
  },
  anthropic: (args = '{"id":"r1","city":"Zürich"}') =>
    sse(
      [
        {
          type: 'message_start',
          message: {
            id: 'msg_1',
            model: models.anthropic,
            usage: {
              input_tokens: 15,
              cache_read_input_tokens: 80,
              cache_creation_input_tokens: 5,
              output_tokens: 1,
            },
          },
        },
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'thinking', thinking: '', signature: '' },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'hidden thought' },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'signature_delta', signature: 'secret-a' },
        },
        { type: 'content_block_stop', index: 0 },
        { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
        {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'text_delta', text: 'Looking é ' },
        },
        { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'now' } },
        { type: 'content_block_stop', index: 1 },
        {
          type: 'content_block_start',
          index: 2,
          content_block: { type: 'tool_use', id: 'toolu_1', name: 'refund_lookup', input: {} },
        },
        ...[args.slice(0, 7), args.slice(7)].map((part) => ({
          type: 'content_block_delta',
          index: 2,
          delta: { type: 'input_json_delta', partial_json: part },
        })),
        { type: 'content_block_stop', index: 2 },
        {
          type: 'message_delta',
          delta: { stop_reason: 'tool_use' },
          usage: { output_tokens: 10 },
        },
        { type: 'message_stop' },
      ],
      true,
    ),
  google: () => {
    const part = (value: object) => ({
      candidates: [{ content: { role: 'model', parts: [value] } }],
    })
    return sse([
      { responseId: 'g1', ...part({ text: 'hidden thought', thought: true }) },
      part({ text: 'Looking é ' }),
      part({ text: 'now' }),
      part({
        functionCall: { id: 'call_g', name: 'refund_lookup', args: { id: 'r1', city: 'Zürich' } },
        thoughtSignature: 'c2VjcmV0LWc=',
      }),
      {
        candidates: [{ finishReason: 'STOP' }],
        usageMetadata: {
          promptTokenCount: 100,
          cachedContentTokenCount: 80,
          candidatesTokenCount: 6,
          thoughtsTokenCount: 4,
          totalTokenCount: 110,
        },
      },
    ])
  },
}
const signatures = { openai: 'secret-o', anthropic: 'secret-a', google: 'c2VjcmV0LWc=' }
const histories = { openai: 'input', anthropic: 'messages', google: 'contents' }

type Sent = { url: string; headers: Headers; body: Record<string, unknown>; redirect: unknown }

/** Splits the body into 5-byte chunks, so events and characters arrive in pieces. */
function stream(
  text: string,
  end: 'close' | 'fail' | 'hang' = 'close',
  signal?: AbortSignal | null,
) {
  const bytes = new TextEncoder().encode(text)
  let at = 0
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      signal?.addEventListener('abort', () => controller.error(new Error(canary)))
    },
    pull(controller) {
      if (at < bytes.length) controller.enqueue(bytes.slice(at, (at += 5)))
      else if (end === 'close') controller.close()
      else if (end === 'fail') controller.error(new Error(canary))
    },
  })
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
}

function serve(t: TestContext, answer: (signal?: AbortSignal | null) => Response) {
  const sent: Sent[] = []
  t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) => {
    assert(typeof init?.body === 'string')
    const body: unknown = JSON.parse(init.body)
    assert(isRecord(body))
    const url = input instanceof Request ? input.url : String(input)
    sent.push({ url, headers: new Headers(init.headers), body, redirect: init.redirect })
    return Promise.resolve(answer(init.signal))
  })
  return sent
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null
const ignore = () => {}
const live = () => new AbortController().signal

/** Asserts a safe failure: a known code and none of the private text anywhere on the error. */
async function fails(call: Promise<unknown>, code: ModelError['code']) {
  const error: unknown = await call.then(
    () => assert.fail('The call succeeded'),
    (reason: unknown) => reason,
  )
  assert(error instanceof ModelError)
  assert.equal(error.code, code)
  assert.equal(error.cause, undefined)
  assert.doesNotMatch(inspect(error, { depth: 9, showHidden: true }), /canary/)
  return error
}

const hosts = {
  openai: 'https://api.openai.com/',
  anthropic: 'https://api.anthropic.com/',
  google: 'https://generativelanguage.googleapis.com/',
}

for (const name of names) {
  test(`${name}: streams text and returns the calls, usage and reasoning`, async (t) => {
    const sent = serve(t, () => stream(replies[name]()))
    let heard = ''
    const reply = await make(name)(request(), live(), (text) => (heard += text))

    assert.equal(heard, 'Looking é now')
    assert.equal(reply.text, 'Looking é now')
    assert.equal(reply.calls.length, 1)
    assert.equal(reply.calls[0]?.name, 'refund_lookup')
    assert.deepEqual(reply.calls[0]?.args, { id: 'r1', city: 'Zürich' })
    const { cost, ...tokens } = reply.usage
    assert.deepEqual(tokens, { input: 20, cached: 80, output: 10 })
    assert(cost !== null && cost > 0)
    assert.equal(reply.model, models[name])
    assert.equal(reply.provider, name)
    assert.match(String(reply.native), new RegExp(signatures[name]))
    assert.doesNotMatch(JSON.stringify({ ...reply, native: null }), /secret|hidden/)

    const [first, ...others] = sent
    assert(first)
    assert.equal(others.length, 0)
    assert(first.url.startsWith(hosts[name]))
    assert.equal(first.redirect, 'error')
    assert.doesNotMatch(first.url, /canary/)
    assert.match(
      JSON.stringify(first.body),
      /"reasoning\.encrypted_content"|"adaptive"|"includeThoughts":true/,
    )
    assert.match(JSON.stringify([...first.headers]), new RegExp(keys[name]))
  })

  test(`${name}: a saved reply keeps the same prefix and its reasoning`, async (t) => {
    const sent = serve(t, () => stream(replies[name]()))
    const model = make(name)
    const reply = await model(request(), live(), ignore)
    const next = (saved: ModelReply): Message[] => [
      { role: 'assistant', reply: saved },
      {
        role: 'tool',
        name: 'refund_lookup',
        call: saved.calls[0]?.id ?? '',
        result: 'It was paid.',
        error: false,
        timestamp: 2,
      },
    ]
    await model(request(next(reply)), live(), ignore)
    await make(name)(request(next(sorted(reply))), live(), ignore)

    const [first, second, reloaded] = sent.map(({ body }) => JSON.stringify(unmarked(body)))
    assert.equal(second, reloaded)
    assert.match(second ?? '', new RegExp(signatures[name]))
    assert.match(second ?? '', /It was paid/)
    const [before, after] = [first, second].map((body) => {
      const parsed: unknown = JSON.parse(body ?? '')
      assert(isRecord(parsed))
      const { [histories[name]]: history, max_tokens: _, generationConfig: __, ...fixed } = parsed
      assert(Array.isArray(history))
      return { history: history.map((item) => JSON.stringify(item)), fixed }
    })
    assert(before && after)
    assert.deepEqual(after.fixed, before.fixed)
    assert.deepEqual(after.history.slice(0, before.history.length), before.history)
    assert(after.history.length > before.history.length)
  })

  test(`${name}: failures say what kind they are and nothing else`, async (t) => {
    const statuses: [number, ModelError['code']][] = [
      [400, 'rejected'],
      [401, 'authentication'],
      [429, 'limited'],
      [503, 'unavailable'],
    ]
    for (const [status, code] of statuses) {
      const sent = serve(t, () =>
        Response.json({ error: { type: canary, message: `${canary} ${keys[name]}` } }, { status }),
      )
      await fails(make(name)(request(), live(), ignore), code)
      assert.equal(sent.length, 1, 'a failed request must not be repeated')
      t.mock.restoreAll()
    }
    t.mock.method(globalThis, 'fetch', () => Promise.reject(new Error(canary)))
    await fails(make(name)(request(), live(), ignore), 'unavailable')
  })

  test(`${name}: a broken or shortened stream is never a reply`, async (t) => {
    const whole = replies[name]()
    const cut = whole.slice(0, whole.lastIndexOf('data: '))
    for (const end of ['close', 'fail'] as const) {
      serve(t, () => stream(cut, end))
      await fails(make(name)(request(), live(), ignore), 'incomplete')
      t.mock.restoreAll()
    }
  })

  test(`${name}: cancelling stops a stream that is waiting`, async (t) => {
    const whole = replies[name]()
    const cut = whole.slice(0, whole.indexOf('now'))
    let upstream: AbortSignal | null | undefined
    serve(t, (signal) => stream(cut, 'hang', (upstream = signal)))
    const cancel = new AbortController()
    await fails(
      make(name)(request(), cancel.signal, () => cancel.abort(new Error(canary))),
      'aborted',
    )
    assert.equal(upstream?.aborted, true)

    const sent = serve(t, () => stream(whole))
    await fails(make(name)(request(), cancel.signal, ignore), 'aborted')
    assert.equal(sent.length, 0)
  })

  test(`${name}: nothing is written to the console`, async (t) => {
    const written = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
      (method) => t.mock.method(console, method, ignore).mock,
    )
    serve(t, () => stream(replies[name]()))
    await make(name)(request(), live(), ignore)
    serve(t, () => stream(replies[name]().slice(0, 300), 'fail'))
    await fails(make(name)(request(), live(), ignore), 'incomplete')
    assert.equal(written.flatMap(({ calls }) => calls).length, 0)
  })
}

for (const name of ['openai', 'anthropic'] as const)
  test(`${name}: malformed arguments are null, not an empty object`, async (t) => {
    serve(t, () => stream(replies[name]('["r1", "Zürich"]')))
    const reply = await make(name)(request(), live(), ignore)
    assert.deepEqual(
      reply.calls.map(({ args }) => args),
      [null],
    )
  })

test('a reply cut off at the output limit fails but reports its usage', async (t) => {
  serve(t, () => stream(replies.anthropic().replace('"tool_use"}', '"max_tokens"}')))
  const error = await fails(make('anthropic')(request(), live(), ignore), 'incomplete')
  assert.equal(error.usage?.output, 10)
  assert((error.usage?.cost ?? 0) > 0)
})

test('Anthropic keeps no thread and may not answer with another model', async (t) => {
  // The catalog lists fallback models for this one.
  const model = { provider: 'anthropic', model: 'claude-fable-5', apiKey: keys.anthropic }
  const sent = serve(t, () => stream(replies.anthropic()))
  await provider(model)(request(), live(), ignore)
  assert(sent[0])
  assert(!('thread' in sent[0].body))
  assert(!('fallbacks' in sent[0].body))
  assert.doesNotMatch(sent[0].headers.get('anthropic-beta') ?? '', /thread|fallback/)
})

test("an error from the caller's onText is passed on and stops the request", async (t) => {
  let upstream: AbortSignal | null | undefined
  serve(t, (signal) => stream(replies.openai(), 'hang', (upstream = signal)))
  const problem = new Error('ours')
  const call = make('openai')(request(), live(), () => {
    throw problem
  })
  await assert.rejects(call, (error) => error === problem)
  assert.equal(upstream?.aborted, true)
})

test('a saved reply that is not ours is refused before anything is sent', async (t) => {
  const sent = serve(t, () => stream(replies.openai()))
  for (const native of [undefined, canary, { role: 'assistant' }, '{"role":"user","content":[]}']) {
    const reply = { text: '', calls: [], native, model: '', provider: '' }
    const usage = { input: 0, cached: 0, output: 0, cost: null }
    const messages: Message[] = [{ role: 'assistant', reply: { ...reply, usage } }]
    await fails(make('openai')(request(messages), live(), ignore), 'invalid')
  }
  assert.equal(sent.length, 0)
})

test('only a known provider, model and API key are accepted', () => {
  const good = { provider: 'openai', model: models.openai, apiKey: keys.openai }
  for (const bad of [
    { ...good, provider: 'openrouter' },
    { ...good, provider: 'constructor' },
    { ...good, model: 'canary-model' },
    { ...good, apiKey: '' },
    { ...good, apiKey: 'canary-chatgpt-token' },
    { provider: 'anthropic', model: models.anthropic, apiKey: 'sk-ant-oat01-canary' },
    { provider: 'google', model: models.google, apiKey: '' },
  ])
    assert.throws(
      () => provider(bad),
      (error) =>
        error instanceof ModelError &&
        error.code === 'configuration' &&
        !inspect(error).includes('canary'),
    )
})

test('ambient settings cannot replace the key, the address or the logging', async (t) => {
  const before = { ...process.env }
  t.after(() => {
    process.env = before
  })
  for (const [name, variable] of [
    ['openai', 'OPENAI_LOG'],
    ['openai', 'OPENAI_CUSTOM_HEADERS'],
    ['openai', 'OPENAI_ORG_ID'],
    ['openai', 'OPENAI_PROJECT_ID'],
    ['anthropic', 'ANTHROPIC_LOG'],
    ['anthropic', 'ANTHROPIC_CUSTOM_HEADERS'],
    ['google', 'GOOGLE_GENAI_USE_VERTEXAI'],
    ['google', 'GOOGLE_GENAI_USE_ENTERPRISE'],
  ] as const) {
    process.env = { ...before, [variable]: 'canary' }
    assert.throws(() => make(name), ModelError)
  }
  process.env = { ...before }
  for (const prefix of [
    'OPENAI',
    'ANTHROPIC',
    'GOOGLE',
    'GEMINI',
    'GOOGLE_GEMINI',
    'GOOGLE_VERTEX',
  ])
    for (const suffix of ['API_KEY', 'ADMIN_KEY', 'AUTH_TOKEN', 'OAUTH_TOKEN', 'BASE_URL'])
      process.env[`${prefix}_${suffix}`] = 'https://ambient.example'
  process.env['PI_CACHE_RETENTION'] = 'long'
  for (const name of names) {
    const sent = serve(t, () => stream(replies[name]()))
    await make(name)(request(), live(), ignore)
    const [first] = sent
    assert(first)
    assert(first.url.startsWith(hosts[name]))
    assert.doesNotMatch(JSON.stringify([...first.headers, first.body]), /ambient|"1h"|"24h"/)
    assert.match(JSON.stringify([...first.headers]), new RegExp(keys[name]))
  }
})

/** What a `jsonb` column does: keys come back in another order. */
function sorted<T>(value: T): T
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item: unknown) => sorted(item))
  if (!isRecord(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, item]) => [key, sorted(item)]),
  )
}

/**
 * Without Anthropic's cache markers, which move to the newest message and are not content. A marked
 * string is sent as a text block, which Anthropic treats as the same content.
 */
function unmarked(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(unmarked)
  if (!isRecord(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'cache_control')
      .map(([key, item]) => [
        key,
        key === 'content' && typeof item === 'string'
          ? [{ type: 'text', text: item }]
          : unmarked(item),
      ]),
  )
}
