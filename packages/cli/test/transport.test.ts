import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingHttpHeaders, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { text } from 'node:stream/consumers'
import { test, type TestContext } from 'node:test'
import { post } from '../src/transport.ts'

const entry = resolve(import.meta.dirname, '../src/index.ts')
const handle = 'synthetic-session-handle'

async function serve(t: TestContext, listener: RequestListener) {
  const server = createServer(listener)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  const { port } = server.address() as AddressInfo // oxlint-disable-line typescript/no-unsafe-type-assertion -- a TCP server always has one
  return port
}

async function signedIn(t: TestContext, port: number) {
  const home = await mkdtemp(join(tmpdir(), 'dipper-transport-'))
  t.after(() => rm(home, { recursive: true }))
  await writeFile(join(home, 'local-' + port + '.session'), handle, { mode: 0o600 })
  return async (args: string[], input = '', env: Record<string, string> = {}) => {
    const child = spawn(process.execPath, [entry, ...args], {
      env: {
        PATH: process.env['PATH'],
        DIPPER_HOME: home,
        DIPPER_URL: 'http://127.0.0.1:' + port,
        ...env,
      },
      timeout: 20000,
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    const [stdout, stderr] = await Promise.all([
      text(child.stdout),
      text(child.stderr),
      once(child, 'close'),
    ])
    return { code: child.exitCode, stdout, stderr }
  }
}

test('sends one direct request with its key, limit and session, even when a proxy is set', async (t) => {
  const seen: {
    method: string | undefined
    url: string | undefined
    headers: IncomingHttpHeaders
    body: string
  }[] = []
  const port = await serve(t, (request, response) => {
    void text(request).then((body) => {
      seen.push({ method: request.method, url: request.url, headers: request.headers, body })
      response.end('{"ok":true,"result":"é\\u009b"}')
    })
  })
  let proxied = 0
  const proxy = await serve(t, (_request, response) => {
    proxied += 1
    response.end('{}')
  })
  const dipper = await signedIn(t, port)
  const done = await dipper(
    ['order', 'show', '--input', '-', '--key', 'key-1\n', '--effect-limit', 'read'],
    '{"name":"Zoë 🐟"}',
    { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: 'http://127.0.0.1:' + proxy },
  )
  assert.deepEqual(done, { code: 0, stdout: '{"ok":true,"result":"é\\u009b"}\n', stderr: '' })
  assert.equal(proxied, 0)
  assert.equal(seen.length, 1)
  assert.partialDeepStrictEqual(seen[0], {
    method: 'POST',
    url: '/v1/operations/order.show',
    body: '{"name":"Zoë 🐟"}',
    headers: {
      host: '127.0.0.1:' + port,
      authorization: 'Bearer ' + handle,
      'content-type': 'application/json',
      'content-length': '20',
      'idempotency-key': 'key-1',
      'dipper-effect-limit': 'read',
    },
  })
})

test('reports refusals as sent, and every broken reply without its contents', async (t) => {
  let received = 0
  const port = await serve(t, (request, response) => {
    received += 1
    request.resume().on('end', () => {
      const kind = request.url?.split('.').at(-1)
      if (kind === 'refused') response.writeHead(403).end('{"ok":false,"code":"forbidden"}')
      else if (kind === 'redirect')
        response.writeHead(307, { location: '/v1/operations/order.landed' }).end('{"ok":true}')
      else if (kind === 'truncated') {
        response.writeHead(200, { 'content-length': '100' }).write('{"ok":true}')
        setImmediate(() => request.socket.end())
      } else if (kind === 'garbage') request.socket.end('leaked ' + handle + '\r\n\r\n')
      else if (kind === 'null') response.end('null')
      else if (kind === 'html') response.writeHead(502).end('<p>leaked</p>')
      else if (kind === 'dropped') request.socket.destroy()
      else response.end('{"ok":true}')
    })
  })
  const dipper = await signedIn(t, port)
  assert.deepEqual(await dipper(['order', 'refused']), {
    code: 1,
    stdout: '',
    stderr: '{"ok":false,"code":"forbidden"}\n',
  })
  const broken = ['redirect', 'truncated', 'garbage', 'null', 'html', 'dropped']
  for (const kind of broken) {
    const { code, stdout, stderr } = await dipper(['order', kind])
    assert.deepEqual({ code, stdout }, { code: 1, stdout: '' }, kind)
    assert.deepEqual(
      JSON.parse(stderr),
      {
        ok: false,
        code: 'client',
        message:
          'Check arguments, private session directory and server availability. Use --help for usage.',
      },
      kind,
    )
  }
  assert.equal(received, 1 + broken.length, 'Followed a redirect or repeated a request')
})

test('a cancelled request stops before sending, before headers and during the body', async (t) => {
  let received = 0
  const port = await serve(t, (request, response) => {
    received += 1
    // Headers or half a body, then silence.
    if (request.url === '/body') response.writeHead(200).write('{"ok":')
  })
  const send = (path: string, signal: AbortSignal) =>
    post('http://127.0.0.1:' + port + path, { authorization: handle }, '{"secret":1}', signal)
  const isPlain = (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.equal(error.message, 'Request failed')
    assert.equal(error.cause, undefined)
    return true
  }
  await assert.rejects(send('/body', AbortSignal.abort()), isPlain)
  assert.equal(received, 0)
  for (const path of ['/headers', '/body']) {
    const started = performance.now()
    await assert.rejects(send(path, AbortSignal.timeout(300)), isPlain)
    assert.ok(performance.now() - started < 5000, path)
  }
  assert.equal(received, 2)
})
