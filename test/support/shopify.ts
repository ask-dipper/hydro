import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { text } from 'node:stream/consumers'
import type { Order } from '../../packages/connectors/src/shopify.ts'

type Account = { host: string; token: string; shopId: string }

/**
 * How to answer one request. The shop reader's own error is in brackets.
 * - `pass`: normally.
 * - `hold`: normally, with the data as it is now, but not until `release`.
 * - `drop`: cuts the connection without a reply (`unavailable`).
 * - `wrong_shop`: normally, but from another shop (`wrong_shop`).
 * - `error`: a GraphQL error (`rejected`).
 * - `warning`: normally, with a warning that the search was not understood (`rejected`).
 * - `repeat`: the first page of orders, whatever the cursor, and a cursor that leads back to it
 *   (`changed`, once an order is seen twice). An identity request is answered normally.
 */
export type Mode = 'hold' | 'drop' | 'wrong_shop' | 'error' | 'repeat' | 'pass' | 'warning'

/** Change `orders`, `development` and `pageSize` on this object itself. A copy has no effect. */
export type Shopify = {
  /** For `node --import`. Use it only with this fixture's test server, and before `close`. */
  preload: string
  account: Account
  /** Every identity or orders request, in order. A paused one is here once it can be released. */
  attempts: { kind: 'identity' | 'orders'; after: string | null; authorized: boolean }[]
  /** Everything in the shop. Each request gets only those in the interval it asks for. */
  orders: Order[]
  development: boolean
  /** The most orders in one page, if the request allows that many. */
  pageSize: number
  /** Queues a mode. Each authorized request uses one up. Without one it gets `pass`. */
  next(mode: Mode): void
  /** Finish all paused answers. Return how many clients were still connected. */
  release(): number
  /** Cuts any open connections, including paused ones. Safe to call repeatedly. */
  close(): Promise<void>
}

/** Part of every scripted error and warning. It must never be shown to anyone. */
export const providerText = 'fixture-private-provider-text'

/** Fields are written as the shop reader returns them, so results can be compared directly. */
export function order(id: number, processedAt: string, amount: string): Order {
  const time = Temporal.Instant.from(processedAt).toString()
  return {
    id: `gid://shopify/Order/${id}`,
    processedAt: time,
    updatedAt: time,
    cancelledAt: null,
    channel: 'web',
    test: true,
    currentSubtotal: { amount, currency: 'USD' },
  }
}

// The only two reads that are answered. Any change to what Dipper asks for must be made here too.
const shopFields = 'shop { id ianaTimezone currencyCode plan { partnerDevelopment } }'
const reads = {
  identity: `query DipperShop { ${shopFields} }`,
  orders: `query DipperOrders($first: Int!, $after: String, $query: String!) { ${shopFields} orders(first: $first, after: $after, query: $query, sortKey: ID) { nodes { id processedAt updatedAt cancelledAt attribution { handle } test currentSubtotalPriceSet { shopMoney { amount currencyCode } } } pageInfo { hasNextPage endCursor } } }`,
}

/** Starts a fake Shopify with one shop, reachable only from this machine. */
export async function shopify(): Promise<Shopify> {
  const account: Account = {
    host: 'fixture.myshopify.com',
    token: `shpat_fixture-${randomBytes(16).toString('hex')}`,
    shopId: 'gid://shopify/Shop/101',
  }
  const path = `/${randomUUID()}`
  const modes: Mode[] = []
  const held = new Set<() => void>()

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, {
        'content-type': 'application/json',
        'x-shopify-api-version': '2026-10',
        connection: 'close',
      })
      response.end(JSON.stringify(body))
    }
    if (request.url !== path) {
      send(404, {})
      return
    }
    // `intercept-shopify.ts` collects the account here as it loads.
    if (request.method === 'GET') {
      send(200, account)
      return
    }
    let body: unknown
    try {
      body = JSON.parse(await text(request))
    } catch {
      // The caller went away before finishing its request, or it did not come from the shop reader.
      response.destroy()
      return
    }
    const asked = read(body)
    if (!asked) {
      send(200, refusal)
      return
    }
    const authorized = request.headers['x-fixture-authorized'] === 'true'
    fixture.attempts.push({ kind: asked.kind, after: asked.after, authorized })
    if (!authorized) {
      send(401, { errors: providerText })
      return
    }
    const mode = modes.shift() ?? 'pass'
    if (mode === 'drop') {
      response.destroy()
      return
    }
    // Written out now, so later changes to the shop can't reach a paused answer.
    const reply = JSON.stringify(mode === 'error' ? refusal : answer(fixture, asked, mode))
    const finish = () => {
      send(200, JSON.parse(reply))
    }
    if (mode === 'hold') {
      held.add(finish)
      response.once('close', () => held.delete(finish))
    } else finish()
  }

  const server = createServer((request, response) => {
    void handle(request, response)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('The shop has no port.')

  // Stack traces quote this address, so it leads to the token instead of holding it.
  const preload = new URL('./intercept-shopify.ts', import.meta.url)
  preload.searchParams.set('at', `http://127.0.0.1:${address.port}${path}`)

  const stop = () =>
    new Promise<void>((resolve, reject) => {
      held.clear()
      server.close((error) => {
        if (error) reject(error)
        else resolve()
      })
      server.closeAllConnections()
    })
  let closing: Promise<void> | undefined

  const fixture: Shopify = {
    preload: preload.href,
    account,
    attempts: [],
    orders: [],
    development: true,
    pageSize: 100,
    next(mode) {
      modes.push(mode)
    },
    release() {
      const count = held.size
      for (const finish of held) finish()
      held.clear()
      return count
    },
    close: () => (closing ??= stop()),
  }
  return fixture
}

type Asked =
  | { kind: 'identity'; after: null }
  | { kind: 'orders'; after: string | null; past: bigint; first: number; from: number; to: number }

const refusal = {
  errors: [{ message: providerText, extensions: { code: 'INTERNAL_SERVER_ERROR' } }],
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** Undefined for anything but the two known reads with sensible variables. */
function read(body: unknown): Asked | undefined {
  if (!isRecord(body) || typeof body['query'] !== 'string' || !isRecord(body['variables'])) return
  const query = body['query'].replaceAll(/\s+/g, ' ').trim()
  const { first, after, query: search, ...others } = body['variables']
  if (Object.keys(others).length > 0) return
  if (query === reads.identity)
    return Object.keys(body['variables']).length === 0
      ? { kind: 'identity', after: null }
      : undefined
  if (query !== reads.orders || typeof search !== 'string') return
  if (typeof first !== 'number' || !Number.isInteger(first) || first < 1 || first > 250) return
  if (after !== null && typeof after !== 'string') return
  const past = after === null ? 0n : position(after)
  const time = String.raw`(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)`
  const [, from, to] =
    new RegExp(`^processed_at:>='${time}' processed_at:<'${time}'$`).exec(search) ?? []
  if (past === undefined || from === undefined || to === undefined) return
  return { kind: 'orders', after, past, first, from: Date.parse(from), to: Date.parse(to) }
}

// Like Shopify's, a cursor marks a place in the ID order, so it survives changes to the shop.
const cursor = (id: bigint) => Buffer.from(`after:${id}`).toString('base64')
function position(value: string): bigint | undefined {
  const id = /^after:(\d+)$/.exec(Buffer.from(value, 'base64').toString())?.[1]
  return id === undefined ? undefined : BigInt(id)
}
const number = ({ id }: Order) => BigInt(id.slice(id.lastIndexOf('/') + 1))

function answer({ account, development, orders, pageSize }: Shopify, asked: Asked, mode: Mode) {
  const shop = {
    id: mode === 'wrong_shop' ? 'gid://shopify/Shop/202' : account.shopId,
    ianaTimezone: 'America/Denver',
    currencyCode: 'USD',
    plan: { partnerDevelopment: development },
  }
  const extensions =
    mode === 'warning'
      ? { search: [{ path: ['orders'], warnings: [{ message: providerText }] }] }
      : {}
  if (asked.kind === 'identity') return { data: { shop }, extensions }

  const past = mode === 'repeat' ? 0n : asked.past
  const rest = orders
    .filter((each) => {
      const time = Date.parse(each.processedAt)
      return time >= asked.from && time < asked.to && number(each) > past
    })
    .toSorted((a, b) => (number(a) < number(b) ? -1 : 1))
  const page = rest.slice(0, Math.min(asked.first, pageSize))
  const last = page.at(-1)
  const nodes = page.map(({ currentSubtotal: { amount, currency }, channel, ...fields }) => ({
    attribution: { handle: channel },
    ...fields,
    currentSubtotalPriceSet: { shopMoney: { amount, currencyCode: currency } },
  }))
  const pageInfo =
    mode === 'repeat'
      ? { hasNextPage: true, endCursor: cursor(0n) }
      : { hasNextPage: rest.length > page.length, endCursor: last ? cursor(number(last)) : null }
  return { data: { shop, orders: { nodes, pageInfo } }, extensions }
}
