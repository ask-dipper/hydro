import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { serveMcp, type CallTool, type Tool } from '../src/index.ts'
import { connect, type Protocol } from './client.ts'

const BEARER = 'test-bearer'
const PROTOCOLS: Protocol[] = ['2025', '2026']
const refund = {
  name: 'refund.request',
  description: 'Request a refund',
  inputSchema: {
    type: 'object',
    properties: { amount: { type: 'integer' } },
    required: ['amount'],
    additionalProperties: false,
  },
} satisfies Tool

async function host(t: TestContext, call: CallTool, tools: readonly Tool[] = [refund]) {
  const calls: { name: string; args: unknown }[] = []
  const replies: Response[] = []
  const app = new Hono()
  app.all('/mcp', async (c) => {
    if (c.req.header('authorization') !== 'Bearer ' + BEARER) return c.text('', 401)
    const response = await serveMcp(c.req.raw, tools, (name, args) => {
      calls.push({ name, args })
      return call(name, args)
    })
    replies.push(response.clone())
    return response
  })
  const server = serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch })
  await once(server, 'listening')
  t.after(async () => {
    const closed = once(server, 'close')
    server.close()
    if ('closeAllConnections' in server) server.closeAllConnections()
    await closed
  })
  const address = server.address()
  assert.ok(typeof address === 'object' && address)
  const url = `http://127.0.0.1:${address.port}/mcp`
  const send = (body: string, headers: Record<string, string> = {}, signal?: AbortSignal) =>
    fetch(url, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + BEARER,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...headers,
      },
      body,
      signal: signal ?? null,
    })
  return { url, calls, replies, send }
}

const message = (method: string, params?: unknown, id: unknown = 1) =>
  JSON.stringify({ jsonrpc: '2.0', id, method, params })
const modern = (method: string, params: Record<string, unknown> = {}) => ({
  body: message(method, {
    ...params,
    _meta: {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '0' },
      'io.modelcontextprotocol/clientCapabilities': {},
    },
  }),
  headers: {
    'mcp-protocol-version': '2026-07-28',
    'mcp-method': method,
    ...(typeof params['name'] === 'string' ? { 'mcp-name': params['name'] } : {}),
  },
})
const done: CallTool = () => Promise.resolve({ ok: true, value: { done: true } })

for (const protocol of PROTOCOLS) {
  test(`the official ${protocol} client lists and calls tools`, async (t) => {
    const secretTool = { ...refund, grant: 'secret-grant' }
    const { url, calls, replies } = await host(
      t,
      (_, args) => Promise.resolve({ ok: true, value: { args } }),
      [secretTool],
    )
    const client = await connect(url, BEARER, protocol)
    assert.deepEqual(await client.listTools(), [refund])
    assert.deepEqual(await client.callTool(refund.name, { amount: 50 }), {
      ok: true,
      value: { args: { amount: 50 } },
    })
    assert.deepEqual(calls, [{ name: refund.name, args: { amount: 50 } }])
    await client.close()

    const text = await Promise.all(replies.map((reply) => reply.text()))
    assert.ok(!text.join('').includes('secret-grant'))
    for (const reply of replies) {
      assert.equal(reply.headers.get('cache-control'), 'no-store')
      assert.equal(reply.headers.get('mcp-session-id'), null)
      if (reply.ok && reply.status !== 202)
        assert.match(reply.headers.get('content-type') ?? '', /^application\/json/)
    }
  })

  test(`the ${protocol} client sees refusals and failures without their cause`, async (t) => {
    let call: CallTool = () => Promise.resolve({ ok: false, value: { code: 'forbidden' } })
    const { url, calls, replies } = await host(t, (name, args) => call(name, args))
    const client = await connect(url, BEARER, protocol)
    t.after(() => client.close())
    assert.deepEqual(await client.callTool(refund.name), {
      ok: false,
      value: { code: 'forbidden' },
    })

    const cycle: { self?: unknown } = {}
    cycle.self = cycle
    const failures: CallTool[] = [
      () => Promise.reject(new Error('secret-cause')),
      () => {
        throw new Error('secret-cause')
      },
      () => Promise.resolve({ ok: true, value: cycle }),
      () => Promise.resolve({ ok: true, value: 1n }),
    ]
    for (const failure of failures) {
      call = failure
      const result = await client.callTool(refund.name)
      assert.equal(result.ok, false)
      assert.match(JSON.stringify(result.value), /did not finish/)
    }
    assert.equal(calls.length, 1 + failures.length)

    await assert.rejects(client.callTool('secret-tool'), /Unknown tool/)
    assert.equal(calls.length, 1 + failures.length)
    const text = await Promise.all(replies.map((reply) => reply.text()))
    assert.doesNotMatch(text.join(''), /secret|node:|\.ts/)
  })
}

test('refuses anything but one valid request, without a call or an echo', async (t) => {
  const { url, calls, send } = await host(t, done)
  const call = { name: refund.name, arguments: { amount: 50 } }
  const request = message('tools/call', call)
  const bad: [body: string, status: number][] = [
    ['{"secret', 400],
    ['', 400],
    ['null', 400],
    [`[${request}]`, 400],
    [`[${request},${request}]`, 400],
    [JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', params: call }), 400],
    [JSON.stringify({ jsonrpc: '2.0', id: 1, result: { secret: true } }), 400],
    [JSON.stringify({ id: 1, method: 'tools/call', params: call }), 400],
    [message('tools/call', call, null), 400],
    [message('tools/call', call, { secret: 1 }), 400],
    [message('tools/call', call, 1.5), 400],
    [message('tools/call', { ...call, pad: 'x'.repeat(64 * 1024) }), 413],
  ]
  for (const [body, status] of bad) {
    const reply = await send(body)
    assert.equal(reply.status, status, body.slice(0, 80))
    assert.doesNotMatch(await reply.text(), /secret/)
  }
  assert.equal((await send(request, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await send(request, { accept: 'application/json' })).status, 406)
  assert.equal((await send(request, { 'mcp-protocol-version': '1999-01-01' })).status, 400)
  for (const method of ['GET', 'DELETE', 'PUT']) {
    const reply = await fetch(url, { method, headers: { authorization: 'Bearer ' + BEARER } })
    assert.equal(reply.status, 405)
    assert.equal(reply.headers.get('allow'), 'POST')
  }
  assert.deepEqual(calls, [])
})

test('refuses malformed calls, other methods and streams in both protocols', async (t) => {
  const { calls, send } = await host(t, done)
  const cases: [method: string, params: Record<string, unknown>, code: number][] = [
    ['tools/call', {}, -32602],
    ['tools/call', { name: refund.name, arguments: ['secret'] }, -32602],
    ['tools/call', { name: refund.name, arguments: 'secret' }, -32602],
    ['tools/call', { name: 'secret' }, -32602],
    ['subscriptions/listen', { notifications: { toolsListChanged: true } }, -32601],
    ['resources/list', {}, -32601],
    ['secret/method', {}, -32601],
  ]
  for (const [method, params, code] of cases) {
    const { body, headers } = modern(method, params)
    for (const reply of [await send(message(method, params)), await send(body, headers)]) {
      assert.match(reply.headers.get('content-type') ?? '', /^application\/json/)
      const text = await reply.text()
      assert.partialDeepStrictEqual(JSON.parse(text), { id: 1, error: { code } })
      assert.doesNotMatch(text, /secret/)
    }
  }
  assert.deepEqual(calls, [])
})

test('refuses a call whose headers name another tool', async (t) => {
  const { calls, send } = await host(t, done)
  const { body, headers } = modern('tools/call', { name: refund.name, arguments: {} })
  assert.equal((await send(body, { ...headers, 'mcp-name': 'other' })).status, 400)
  assert.deepEqual(calls, [])
  assert.equal((await send(body, headers)).status, 200)
  assert.equal(calls.length, 1)
})

test('accepts notifications without acting on them', async (t) => {
  const { calls, send } = await host(t, done)
  for (const method of ['notifications/initialized', 'notifications/cancelled']) {
    const reply = await send(JSON.stringify({ jsonrpc: '2.0', method, params: { requestId: 1 } }))
    assert.equal(reply.status, 202)
    assert.equal(await reply.text(), '')
  }
  assert.deepEqual(calls, [])
})

test('waits for a call to end after its client disconnects', { timeout: 5000 }, async (t) => {
  for (const { body, headers } of [
    { body: message('tools/call', { name: refund.name }), headers: {} },
    modern('tools/call', { name: refund.name }),
  ]) {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const abort = new AbortController()
    const { replies, send } = await host(t, async () => {
      started.resolve()
      await release.promise
      return { ok: true, value: null }
    })
    const lost = assert.rejects(send(body, headers, abort.signal))
    await started.promise
    abort.abort()
    await lost
    // The server is still waiting, and still answers others.
    assert.equal((await send(message('ping'))).status, 200)
    assert.equal(replies.length, 1)
    release.resolve()
    while (replies.length < 2) await new Promise(setImmediate)
    assert.equal(replies[1]?.status, 200)
  }
})

test('the test client keeps its credential on the loopback origin', async (t) => {
  for (const url of ['http://example.com/mcp', 'https://127.0.0.1/mcp', 'http://127.0.0.1.nip.io'])
    await assert.rejects(connect(url, BEARER), /loopback/)

  let leaked = false
  const app = new Hono()
  app.all('/other', (c) => {
    leaked = true
    return c.text('')
  })
  app.all('/mcp', (c) => c.redirect('/other', 307))
  const server = serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch })
  t.after(() => server.close())
  await once(server, 'listening')
  const address = server.address()
  assert.ok(typeof address === 'object' && address)
  for (const protocol of PROTOCOLS)
    await assert.rejects(connect(`http://127.0.0.1:${address.port}/mcp`, BEARER, protocol))
  assert.equal(leaked, false)
})
