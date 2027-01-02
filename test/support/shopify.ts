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
 * - `drop_after_write`: applies a tag mutation, then cuts the connection without a reply.
 * - `wrong_shop`: normally, but from another shop (`wrong_shop`).
 * - `error`: a GraphQL error (`rejected`).
 * - `warning`: normally, with a warning that the search was not understood (`rejected`).
 * - `repeat`: the first page of orders, whatever the cursor, and a cursor that leads back to it
 *   (`changed`, once an order is seen twice). An identity request is answered normally.
 */
export type Mode =
  | 'hold'
  | 'drop'
  | 'drop_after_write'
  | 'wrong_shop'
  | 'error'
  | 'repeat'
  | 'pass'
  | 'warning'

/** Change `orders`, `tags`, `development` and `pageSize` on this object itself. A copy has no effect. */
export type Shopify = {
  /** For `node --import`. Use it only with this fixture's test server, and before `close`. */
  preload: string
  account: Account
  /** Every request, in order. A paused one is here once it can be released. */
  attempts: {
    kind:
      | 'identity'
      | 'orders'
      | 'order_tags'
      | 'tags_add'
      | 'tags_remove'
      | 'order_refunds'
      | 'refund_create'
    after: string | null
    authorized: boolean
  }[]
  /** Everything in the shop. Each request gets only those in the interval it asks for. */
  orders: Order[]
  /** Order tags keyed by Shopify order GID. */
  tags: Map<string, string[]>
  /** Refunds created per Shopify order GID. */
  refunds: Map<string, { id: string; amount: string; note: string | null }[]>
  /** Sale transaction amount per Shopify order GID (defaults to '500.00'). */
  orderAmounts: Map<string, string>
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

// The fixed reads and mutations that are answered. Any change to what Dipper asks for must be made here too.
const shopFields = 'shop { id ianaTimezone currencyCode plan { partnerDevelopment } }'
const reads = {
  identity: `query DipperShop { ${shopFields} }`,
  orders: `query DipperOrders($first: Int!, $after: String, $query: String!) { ${shopFields} orders(first: $first, after: $after, query: $query, sortKey: ID) { nodes { id processedAt updatedAt cancelledAt attribution { handle } test currentSubtotalPriceSet { shopMoney { amount currencyCode } } } pageInfo { hasNextPage endCursor } } }`,
  orderTags: `query DipperOrderTags($id: ID!) { ${shopFields} order(id: $id) { id tags updatedAt } }`,
  tagsAdd: `mutation DipperAddOrderTag($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { node { ... on Order { id tags updatedAt } } userErrors { field message } } }`,
  tagsRemove: `mutation DipperRemoveOrderTag($id: ID!, $tags: [String!]!) { tagsRemove(id: $id, tags: $tags) { node { ... on Order { id tags updatedAt } } userErrors { field message } } }`,
  orderRefunds: `query DipperOrderRefunds($id: ID!) { ${shopFields} order(id: $id) { id updatedAt currencyCode totalRefundedSet { shopMoney { amount currencyCode } } refunds(first: 20) { id createdAt note totalRefundedSet { shopMoney { amount currencyCode } } } transactions(first: 20) { id kind status gateway amountSet { shopMoney { amount currencyCode } } } } }`,
  refundCreate: `mutation DipperRefundOrder($input: RefundInput!, $key: String!) { refundCreate(input: $input) @idempotent(key: $key) { refund { id createdAt note totalRefundedSet { shopMoney { amount currencyCode } } } userErrors { field message } } }`,
}

/** Starts a fake Shopify with one shop, reachable only from this machine. */
export async function shopify(options: { write?: boolean } = {}): Promise<Shopify> {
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
      send(200, { ...account, ...(options.write && { write: true }) })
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
    if (mode === 'drop_after_write') {
      response.destroy()
      return
    }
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
    tags: new Map(),
    refunds: new Map(),
    orderAmounts: new Map(),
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
  | { kind: 'order_tags'; after: null; id: string }
  | { kind: 'tags_add'; after: null; id: string; tags: string[] }
  | { kind: 'tags_remove'; after: null; id: string; tags: string[] }
  | { kind: 'order_refunds'; after: null; id: string }
  | {
      kind: 'refund_create'
      after: null
      orderId: string
      amount: string
      note: string | null
    }

const refusal = {
  errors: [{ message: providerText, extensions: { code: 'INTERNAL_SERVER_ERROR' } }],
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** Undefined for anything but the known reads and tag mutations with sensible variables. */
function read(body: unknown): Asked | undefined {
  if (!isRecord(body) || typeof body['query'] !== 'string' || !isRecord(body['variables'])) return
  const query = body['query'].replaceAll(/\s+/g, ' ').trim()
  if (query === reads.identity)
    return Object.keys(body['variables']).length === 0
      ? { kind: 'identity', after: null }
      : undefined
  if (query === reads.orderTags || query === reads.orderRefunds) {
    const { id, ...rest } = body['variables']
    return Object.keys(rest).length === 0 && typeof id === 'string'
      ? { kind: query === reads.orderTags ? 'order_tags' : 'order_refunds', after: null, id }
      : undefined
  }
  if (query === reads.refundCreate) {
    const { input, key, ...rest } = body['variables']
    if (
      Object.keys(rest).length === 0 &&
      typeof key === 'string' &&
      isRecord(input) &&
      typeof input['orderId'] === 'string'
    ) {
      const txs = Array.isArray(input['transactions']) ? input['transactions'] : []
      const firstTx = isRecord(txs[0]) ? txs[0] : undefined
      if (firstTx && typeof firstTx['amount'] === 'string') {
        return {
          kind: 'refund_create',
          after: null,
          orderId: input['orderId'],
          amount: firstTx['amount'],
          note: typeof input['note'] === 'string' ? input['note'] : null,
        }
      }
    }
    return
  }
  if (query === reads.tagsAdd || query === reads.tagsRemove) {
    const { id, tags, ...rest } = body['variables']
    if (
      Object.keys(rest).length === 0 &&
      typeof id === 'string' &&
      Array.isArray(tags) &&
      tags.every((entry): entry is string => typeof entry === 'string')
    )
      return {
        kind: query === reads.tagsAdd ? 'tags_add' : 'tags_remove',
        after: null,
        id,
        tags,
      }
    return
  }
  const { first, after, query: search, ...others } = body['variables']
  if (Object.keys(others).length > 0) return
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

function answer(
  { account, development, orders, tags, refunds, orderAmounts, pageSize }: Shopify,
  asked: Asked,
  mode: Mode,
) {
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
  if (asked.kind === 'order_refunds') {
    const list = refunds.get(asked.id)
    if (!list) return { data: { shop, order: null }, extensions }
    const total = list.reduce((sum, item) => sum + Number(item.amount), 0).toFixed(2)
    return {
      data: {
        shop,
        order: {
          id: asked.id,
          updatedAt: '2027-01-02T03:00:00Z',
          currencyCode: 'USD',
          totalRefundedSet: { shopMoney: { amount: total, currencyCode: 'USD' } },
          refunds: list.map((item) => ({
            id: item.id,
            createdAt: '2027-01-02T03:05:00Z',
            note: item.note,
            totalRefundedSet: { shopMoney: { amount: item.amount, currencyCode: 'USD' } },
          })),
          transactions: [
            {
              id: 'gid://shopify/OrderTransaction/9001',
              kind: 'SALE',
              status: 'SUCCESS',
              gateway: 'manual',
              amountSet: {
                shopMoney: { amount: orderAmounts.get(asked.id) ?? '500.00', currencyCode: 'USD' },
              },
            },
          ],
        },
      },
      extensions,
    }
  }
  if (asked.kind === 'refund_create') {
    const list = refunds.get(asked.orderId)
    if (!list) {
      return {
        data: {
          refundCreate: {
            refund: null,
            userErrors: [{ field: ['orderId'], message: providerText }],
          },
        },
        extensions,
      }
    }
    const created = {
      id: `gid://shopify/Refund/${7000 + list.length + 1}`,
      amount: asked.amount,
      note: asked.note,
    }
    list.push(created)
    return {
      data: {
        refundCreate: {
          refund: {
            id: created.id,
            createdAt: '2027-01-02T03:05:00Z',
            note: created.note,
            totalRefundedSet: { shopMoney: { amount: created.amount, currencyCode: 'USD' } },
          },
          userErrors: [],
        },
      },
      extensions,
    }
  }
  if (asked.kind === 'order_tags') {
    const existing = tags.get(asked.id)
    return {
      data: {
        shop,
        order: existing
          ? { id: asked.id, tags: [...existing].sort(), updatedAt: '2027-01-02T03:00:00Z' }
          : null,
      },
      extensions,
    }
  }
  if (asked.kind === 'tags_add' || asked.kind === 'tags_remove') {
    const existing = tags.get(asked.id)
    const field = asked.kind === 'tags_add' ? 'tagsAdd' : 'tagsRemove'
    if (!existing) {
      return {
        data: { [field]: { node: null, userErrors: [{ field: ['id'], message: providerText }] } },
        extensions,
      }
    }
    const next = new Set(existing)
    for (const tag of asked.tags) {
      if (asked.kind === 'tags_add') next.add(tag)
      else next.delete(tag)
    }
    const updated = [...next].sort()
    tags.set(asked.id, updated)
    return {
      data: {
        [field]: {
          node: { id: asked.id, tags: updated, updatedAt: '2027-01-02T03:05:00Z' },
          userErrors: [],
        },
      },
      extensions,
    }
  }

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
