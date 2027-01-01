// Preloaded only in a test server. Sends the one scripted provider address to the local fixture and
// keeps every other connection on this machine. `model.ts` puts the settings in this file's address.
import { Socket } from 'node:net'
import type { Interception } from './model.ts'

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `model.ts` is the only writer.
const settings = JSON.parse(new URL(import.meta.url).searchParams.get('with') ?? '') as Interception
const { models, from, to, header } = settings
process.env['DIPPER_MODELS'] = JSON.stringify(models)

// Every TCP connection passes here, including those made by fetch, TLS, WebSocket and database clients.
const local = new Set(['127.0.0.1', '::1', 'localhost'])
const { connect } = Socket.prototype
Socket.prototype.connect = function (this: Socket, ...args: unknown[]): Socket {
  // Node's own callers pass one list. The host is in its options, or follows the port. None means here.
  const list: unknown[] = Array.isArray(args[0]) ? args[0] : args
  const [first, second] = list
  const host: unknown =
    typeof first === 'object' && first !== null && 'host' in first ? first.host : second
  if (typeof host === 'string' && !local.has(host))
    throw new Error('A test server may not connect to another machine.')
  Reflect.apply(connect, this, args)
  return this
}

const send = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input)
  if (url !== from) return send(input, init)
  const request = new Request(input, init)
  const credentials = ['authorization', 'x-api-key', 'cookie'].filter((name) =>
    request.headers.has(name),
  )
  if (credentials.join() !== header.name || request.headers.get(header.name) !== header.value)
    return Response.json({ error: { type: 'authentication_error' } }, { status: 401 })
  // Only the body goes on. The headers, with the credential, stop here.
  return send(to, {
    method: request.method,
    headers: { 'content-type': 'application/json' },
    body: await request.text(),
    redirect: 'error',
    signal: init?.signal ?? request.signal,
  })
}
