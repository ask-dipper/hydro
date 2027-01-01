/**
 * A fake outside shop. It runs as its own process, so it keeps counting when our server dies.
 *   basic.example ignores idempotency keys: sending twice refunds twice.
 *   safe.example  remembers them: sending twice with one key refunds once.
 */
import { createServer, type IncomingMessage } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

type Refund = { id: string; account: string; order: string; cents: number; key: string }
type Mode = 'normal' | 'refuse' | 'hang_after_accepting' | 'hang_before_accepting' | 'error_after_accepting'

const file = process.env.SHOP_STATE
let refunds: Refund[] = []
let requests = 0
let mode: Mode = 'normal'
let rememberMs = 86_400_000
const keys = new Map<string, { refund: Refund; at: number }>()
if (file) {
  try { refunds = JSON.parse(readFileSync(file, 'utf8')) } catch { /* first start */ }
  for (const r of refunds) keys.set(r.key, { refund: r, at: Date.now() })
}
const save = () => {
  if (!file) return
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(refunds))
}

async function body(req: IncomingMessage) {
  let text = ''
  for await (const chunk of req) text += chunk
  return text ? JSON.parse(text) : {}
}

const server = createServer(async (req, res) => {
  const reply = (status: number, value: unknown) =>
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
  const input = await body(req)

  // Controls for tests and the demo. A real shop has none of these.
  if (req.url === '/_refunds') return reply(200, { refunds, requests })
  if (req.url === '/_control') {
    mode = input.mode ?? mode
    rememberMs = input.rememberMs ?? rememberMs
    if (input.wipe) { refunds = []; keys.clear(); requests = 0; save() }
    return reply(200, { mode })
  }

  const account = req.url?.match(/^\/([\w.]+)\/refunds$/)?.[1]
  if (req.method !== 'POST' || !account) return reply(404, { error: 'not found' })
  requests++
  const key = String(req.headers['idempotency-key'])
  if (mode === 'refuse') return reply(422, { error: 'order cannot be refunded' })
  if (mode === 'hang_before_accepting') return

  const earlier = keys.get(key)
  if (account === 'safe.example' && earlier && Date.now() - earlier.at < rememberMs) {
    return reply(200, earlier.refund)
  }
  const refund = { id: `shop_${refunds.length + 1}`, account, order: input.order, cents: input.cents, key }
  refunds.push(refund)
  keys.set(key, { refund, at: Date.now() })
  save()
  if (mode === 'hang_after_accepting') return
  if (mode === 'error_after_accepting') return reply(500, { error: 'something went wrong' })
  reply(200, refund)
})

server.listen(Number(process.env.SHOP_PORT ?? 55433), '127.0.0.1', () => {
  const address = server.address()
  console.log(`READY ${typeof address === 'object' && address ? address.port : ''}`)
})
