// Preloaded only in a test server. Sends the one fake shop address to the local fixture and keeps
// every other connection on this machine. `shopify.ts` puts the fixture's address in this file's own.
import { Socket } from 'node:net'
import type { Shopify } from './shopify.ts'

const at = new URL(import.meta.url).searchParams.get('at') ?? ''
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `shopify.ts` is the only writer.
const account = (await (await fetch(at, { redirect: 'error' })).json()) as Shopify['account']
// Nothing below waits, so another preload can't replace `fetch` or `connect` halfway through.
process.env['DIPPER_SHOPS'] = JSON.stringify({ demo: account })
process.env['DIPPER_TEST_PUBLICATIONS'] = '1'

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

const from = `https://${account.host}/admin/api/2026-10/graphql.json`
const send = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input)
  if (url !== from) return send(input, init)
  const request = new Request(input, init)
  const authorized =
    request.headers.get('x-shopify-access-token') === account.token &&
    !request.headers.has('authorization') &&
    !request.headers.has('cookie')
  // The token stops here. The fixture learns only whether it was right.
  return send(at, {
    method: request.method,
    headers: { 'content-type': 'application/json', 'x-fixture-authorized': String(authorized) },
    body: await request.text(),
    redirect: 'error',
    signal: init?.signal ?? request.signal,
  })
}
