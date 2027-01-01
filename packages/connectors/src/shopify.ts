// This server adapter can send two fixed reads and nothing else.
// Shopify pages are not a snapshot. A successful read has no known gaps or duplicates, but an order
// that arrived or changed during the read can be missing. Read recent intervals again.

const version = '2026-10'
export const orders = Object.freeze({
  connector: 'shopify',
  operation: 'shopify.orders',
  contract: `shopify/${version}/test-orders/v1`,
  keyPattern: '^gid://shopify/Order/[1-9][0-9]{0,19}$',
  open: openShop,
  failure(error: unknown) {
    return error instanceof ShopifyError ? error.code : undefined
  },
} as const)

const pageSize = 100
const maxPages = 20
const maxBytes = 256 * 1024
const day = 24 * 60 * 60 * 1000

const shopFields = 'shop { id ianaTimezone currencyCode plan { partnerDevelopment } }'
const shopQuery = `query DipperShop { ${shopFields} }`
// Sorting by ID follows Shopify's advice for complete reads: an update can never move an order past
// the cursor. No customer, address, note, name or tag is requested.
const ordersQuery = `query DipperOrders($first: Int!, $after: String, $query: String!) {
  ${shopFields}
  orders(first: $first, after: $after, query: $query, sortKey: ID) {
    nodes {
      id
      processedAt
      updatedAt
      cancelledAt
      attribution { handle }
      test
      currentSubtotalPriceSet { shopMoney { amount currencyCode } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

const failures = {
  configuration: 'Check the shop host, shop ID, access token and deadline.',
  input:
    'Use whole UTC seconds, at most 14 days, all within the last 60 days, and 1 to 1000 orders.',
  denied: 'Shopify refused access. Check the token, its scopes and protected customer data access.',
  throttled: 'Shopify is limiting requests. Try again later.',
  timeout: 'Shopify did not finish before the deadline.',
  cancelled: 'The read was cancelled.',
  unavailable: 'Shopify could not be reached or did not answer normally.',
  version: `Shopify did not answer with API version ${version}. Update this package.`,
  rejected: 'Shopify reported an error or a warning about the query.',
  invalid: 'Shopify sent a reply this package does not understand.',
  wrong_shop: 'This host and token reach a different shop.',
  too_many: 'The interval holds more orders than allowed. Use a shorter interval.',
  changed: 'The shop changed during the read. Read the interval again.',
}

/** Never carries the token, the request or anything Shopify sent. */
export class ShopifyError extends Error {
  readonly code: keyof typeof failures
  constructor(code: keyof typeof failures) {
    super(failures[code])
    this.name = 'ShopifyError'
    this.code = code
  }
}

export type Shop = {
  id: string
  timezone: string
  currency: string
  /** Shopify's own claim that this is a partner development store. */
  development: boolean
}
export type Order = {
  id: string
  processedAt: string
  updatedAt: string
  cancelledAt: string | null
  /** The order's attributed sales channel, such as web or pos. */
  channel: string
  /** Paid through a test gateway. Orders in a development store can still say false. */
  test: boolean
  /** An exact decimal, never a number. The currency is the shop's when the order was placed. */
  currentSubtotal: { amount: string; currency: string }
}
export type Orders = {
  shop: Shop
  /** By processing time, then ID. */
  orders: Order[]
}
export type ShopReader = {
  identity(): Promise<Shop>
  /** Orders processed from `from` up to, but not including, `until`. All of them or an error. */
  orders(input: {
    from: string
    until: string
    maxOrders: number
    beforePage?: () => Promise<void>
  }): Promise<Orders>
}

type Json = Record<string, unknown>
const isJson = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function json(value: unknown): Json {
  if (!isJson(value)) throw new ShopifyError('invalid')
  return value
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new ShopifyError('invalid')
  return value
}
function text(value: unknown, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw new ShopifyError('invalid')
  return value
}
function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new ShopifyError('invalid')
  return value
}
function instant(value: unknown): string {
  try {
    return Temporal.Instant.from(text(value, /^\d{4}-/)).toString()
  } catch {
    throw new ShopifyError('invalid')
  }
}
function timezone(value: unknown): string {
  const name = text(value, /^[A-Za-z][\w+/-]*$/)
  try {
    new Intl.DateTimeFormat('en', { timeZone: name })
  } catch {
    throw new ShopifyError('invalid')
  }
  return name
}
const currency = (value: unknown) => text(value, /^[A-Z]{3}$/)
const shopGid = /^gid:\/\/shopify\/Shop\/[1-9]\d{0,19}$/
const orderGid = /^gid:\/\/shopify\/Order\/[1-9]\d{0,19}$/

function toOrder(value: unknown): Order {
  const node = json(value)
  const money = json(json(node['currentSubtotalPriceSet'])['shopMoney'])
  return {
    id: text(node['id'], orderGid),
    processedAt: instant(node['processedAt']),
    updatedAt: instant(node['updatedAt']),
    cancelledAt: node['cancelledAt'] === null ? null : instant(node['cancelledAt']),
    channel: text(json(node['attribution'])['handle'], /^[a-z][a-z0-9_]{0,62}$/),
    test: flag(node['test']),
    currentSubtotal: {
      amount: text(money['amount'], /^-?\d{1,20}(\.\d{1,10})?$/),
      currency: currency(money['currencyCode']),
    },
  }
}

const idNumber = (order: Order) => BigInt(order.id.slice(order.id.lastIndexOf('/') + 1))
function byTimeThenId(a: Order, b: Order): number {
  const time = Temporal.Instant.compare(a.processedAt, b.processedAt)
  return time || (idNumber(a) < idNumber(b) ? -1 : 1)
}

async function readText(response: Response): Promise<string> {
  const chunks: Uint8Array[] = []
  let length = 0
  // Leaving the loop early also stops the download.
  for await (const chunk of response.body ?? []) {
    length += chunk.byteLength
    if (length > maxBytes) throw new ShopifyError('invalid')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** Returns `data` only if Shopify reported no error and understood the whole search. */
function dataOf(body: string): Json {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    throw new ShopifyError('invalid')
  }
  const reply = json(parsed)
  if (reply['errors'] !== undefined) {
    const errors = Array.isArray(reply['errors']) ? reply['errors'] : []
    const codes = errors.map((error: unknown) =>
      isJson(error) && isJson(error['extensions']) ? error['extensions']['code'] : undefined,
    )
    if (codes.includes('THROTTLED')) throw new ShopifyError('throttled')
    if (codes.includes('ACCESS_DENIED')) throw new ShopifyError('denied')
    throw new ShopifyError('rejected')
  }
  // Shopify answers 200 and may ignore a filter it did not understand.
  const extensions = json(reply['extensions'] ?? {})
  for (const search of list(extensions['search'] ?? []))
    if (list(json(search)['warnings'] ?? []).length > 0) throw new ShopifyError('rejected')
  return json(reply['data'])
}

/** Whole seconds only, because the search is not documented to compare anything finer. */
function boundary(value: string): number {
  const time = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.000)?Z$/.test(value) ? Date.parse(value) : NaN
  // The round trip refuses dates such as February 30.
  if (Number.isNaN(time) || seconds(time) !== value.replace('.000Z', 'Z'))
    throw new ShopifyError('input')
  return time
}
const seconds = (time: number) => new Date(time).toISOString().replace('.000Z', 'Z')

/**
 * Binds a token to one shop. Nothing is sent until a method is called. `deadlineMs` covers one whole
 * call, including every page. Nothing is retried, so the caller can count and space its attempts.
 */
export function openShop(options: {
  host: string
  token: string
  shopId: string
  deadlineMs: number
  signal?: AbortSignal
}): ShopReader {
  const { host, token, shopId, deadlineMs, signal: caller } = options
  if (
    !/^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/.test(host) ||
    !/^[\x21-\x7e]{1,512}$/.test(token) ||
    !shopGid.test(shopId) ||
    !Number.isInteger(deadlineMs) ||
    deadlineMs < 1 ||
    deadlineMs > 120_000
  )
    throw new ShopifyError('configuration')
  const endpoint = `https://${host}/admin/api/${version}/graphql.json`

  async function ask(query: string, variables: Json, signal: AbortSignal): Promise<Json> {
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        // `fetch` would carry this custom token header along to another host.
        redirect: 'error',
        signal,
        headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
        body: JSON.stringify({ query, variables }),
      })
      const { status } = response
      if (status !== 200) {
        await response.body?.cancel()
        if (status === 401 || status === 403) throw new ShopifyError('denied')
        throw new ShopifyError(status === 429 ? 'throttled' : 'unavailable')
      }
      // Once a version retires, Shopify silently answers with a newer one.
      if (response.headers.get('X-Shopify-API-Version') !== version) {
        await response.body?.cancel()
        throw new ShopifyError('version')
      }
      return dataOf(await readText(response))
    } catch (error) {
      if (error instanceof ShopifyError) throw error
      // The original error can quote the request, so it is dropped rather than attached.
      if (caller?.aborted) throw new ShopifyError('cancelled')
      throw new ShopifyError(signal.aborted ? 'timeout' : 'unavailable')
    }
  }

  function toShop(data: Json): Shop {
    const shop = json(data['shop'])
    if (text(shop['id'], shopGid) !== shopId) throw new ShopifyError('wrong_shop')
    return {
      id: shopId,
      timezone: timezone(shop['ianaTimezone']),
      currency: currency(shop['currencyCode']),
      development: flag(json(shop['plan'])['partnerDevelopment']),
    }
  }

  const start = () => {
    const deadline = AbortSignal.timeout(deadlineMs)
    return caller ? AbortSignal.any([caller, deadline]) : deadline
  }

  return {
    async identity() {
      return toShop(await ask(shopQuery, {}, start()))
    },

    async orders({ from, until, maxOrders, beforePage }) {
      const [first, last, now] = [boundary(from), boundary(until), Date.now()]
      if (
        first >= last ||
        last - first > 14 * day ||
        // An unfinished interval would look complete.
        last > now ||
        // Without an extra scope Shopify leaves out older orders and does not say so.
        first < now - 60 * day ||
        !Number.isInteger(maxOrders) ||
        maxOrders < 1 ||
        maxOrders > 1000
      )
        throw new ShopifyError('input')
      const query = `processed_at:>='${seconds(first)}' processed_at:<'${seconds(last)}'`
      const signal = start()
      const found = new Map<string, Order>()
      let shop: Shop | undefined
      let after: string | null = null

      for (let page = 0; page < maxPages; page++) {
        const size = Math.min(pageSize, maxOrders - found.size)
        await beforePage?.()
        const data = await ask(ordersQuery, { first: size, after, query }, signal)
        // Every page proves which shop it came from.
        const current = toShop(data)
        shop ??= current
        if (
          current.timezone !== shop.timezone ||
          current.currency !== shop.currency ||
          current.development !== shop.development
        )
          throw new ShopifyError('changed')

        const connection = json(data['orders'])
        const nodes = list(connection['nodes'])
        if (nodes.length > size) throw new ShopifyError('invalid')
        for (const node of nodes) {
          const order = toOrder(node)
          const time = Temporal.Instant.from(order.processedAt).epochMilliseconds
          // Shopify ignored the filter, so its answer could be missing orders too.
          if (time < first || time >= last) throw new ShopifyError('invalid')
          if (found.has(order.id)) throw new ShopifyError('changed')
          found.set(order.id, order)
        }

        const info = json(connection['pageInfo'])
        if (!flag(info['hasNextPage']))
          return { shop, orders: [...found.values()].sort(byTimeThenId) }
        if (nodes.length === 0) throw new ShopifyError('invalid')
        if (found.size >= maxOrders) throw new ShopifyError('too_many')
        after = text(info['endCursor'], /^[\x21-\x7e]{1,2048}$/)
      }
      throw new ShopifyError('too_many')
    },
  }
}
