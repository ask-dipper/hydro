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
const tagText = /^[^\x00-\x1f,]{1,40}$/

const orderTagsQuery = `query DipperOrderTags($id: ID!) {
  ${shopFields}
  order(id: $id) {
    id
    tags
    updatedAt
  }
}`
const addTagMutation = `mutation DipperAddOrderTag($id: ID!, $tags: [String!]!) {
  tagsAdd(id: $id, tags: $tags) {
    node {
      ... on Order {
        id
        tags
        updatedAt
      }
    }
    userErrors { field message }
  }
}`
const removeTagMutation = `mutation DipperRemoveOrderTag($id: ID!, $tags: [String!]!) {
  tagsRemove(id: $id, tags: $tags) {
    node {
      ... on Order {
        id
        tags
        updatedAt
      }
    }
    userErrors { field message }
  }
}`
const orderRefundsQuery = `query DipperOrderRefunds($id: ID!) {
  ${shopFields}
  order(id: $id) {
    id
    updatedAt
    currencyCode
    totalRefundedSet { shopMoney { amount currencyCode } }
    refunds(first: 20) {
      id
      createdAt
      note
      totalRefundedSet { shopMoney { amount currencyCode } }
    }
    transactions(first: 20) {
      id
      kind
      status
      gateway
      amountSet { shopMoney { amount currencyCode } }
    }
  }
}`
const refundOrderMutation = `mutation DipperRefundOrder($input: RefundInput!, $key: String!) {
  refundCreate(input: $input) @idempotent(key: $key) {
    refund {
      id
      createdAt
      note
      totalRefundedSet { shopMoney { amount currencyCode } }
    }
    userErrors { field message }
  }
}`

export type OrderTagsState = {
  id: string
  tags: string[]
  updatedAt: string
}
export type OrderTagsLookup = {
  shop: Shop
  order: OrderTagsState | null
}
export type RefundEntry = {
  id: string
  createdAt: string
  note: string | null
  amount: string
  currency: string
}
export type OrderRefundsState = {
  id: string
  updatedAt: string
  currency: string
  totalRefunded: string
  refunds: RefundEntry[]
  saleTransaction: { id: string; gateway: string; amount: string } | null
}
export type OrderRefundsLookup = {
  shop: Shop
  order: OrderRefundsState | null
}
export type ShopAuth = { token: string } | { clientId: string; clientSecret: string }
export type ShopActions = {
  identity(): Promise<Shop>
  orderTags(orderId: string): Promise<OrderTagsLookup>
  addOrderTag(input: { orderId: string; tag: string }): Promise<OrderTagsState>
  removeOrderTag(input: { orderId: string; tag: string }): Promise<OrderTagsState>
  orderRefunds(orderId: string): Promise<OrderRefundsLookup>
  refundOrder(input: {
    orderId: string
    amountCents: number
    note: string
    idempotencyKey: string
  }): Promise<RefundEntry>
}

export const shopifyAddTag = Object.freeze({
  connector: 'shopify',
  action: 'shopify.add_tag',
  undo: 'shopify.remove_tag',
  overlap: ['order_id', 'tag'] as const,
  rememberedSeconds: null,
  open: openShopActions,
} as const)

export const shopifyRefund = Object.freeze({
  connector: 'shopify',
  action: 'shopify.refund',
  undo: 'none',
  overlap: ['order_id'] as const,
  rememberedSeconds: null,
  open: openShopActions,
} as const)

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

const refundGid = /^gid:\/\/shopify\/Refund\/[1-9]\d{0,19}$/
const txGid = /^gid:\/\/shopify\/OrderTransaction\/[1-9]\d{0,19}$/

function toRefundEntry(value: unknown): RefundEntry {
  const node = json(value)
  const money = json(json(node['totalRefundedSet'])['shopMoney'])
  return {
    id: text(node['id'], refundGid),
    createdAt: instant(node['createdAt']),
    note: node['note'] === null || node['note'] === undefined ? null : String(node['note']),
    amount: text(money['amount'], /^-?\d{1,20}(\.\d{1,10})?$/),
    currency: currency(money['currencyCode']),
  }
}

function toOrderRefunds(value: unknown, expectedId: string): OrderRefundsState {
  const node = json(value)
  const id = text(node['id'], orderGid)
  if (id !== expectedId) throw new ShopifyError('invalid')
  const totalMoney = json(json(node['totalRefundedSet'])['shopMoney'])
  const refunds = list(node['refunds'] ?? []).map(toRefundEntry)
  let saleTransaction: OrderRefundsState['saleTransaction'] = null
  for (const rawTx of list(node['transactions'] ?? [])) {
    const entry = json(rawTx)
    const kind = entry['kind']
    const status = entry['status']
    if ((kind === 'SALE' || kind === 'CAPTURE') && status === 'SUCCESS') {
      const txMoney = json(json(entry['amountSet'])['shopMoney'])
      saleTransaction = {
        id: text(entry['id'], txGid),
        gateway: text(entry['gateway'], /^[^\x00-\x1f]{1,80}$/),
        amount: text(txMoney['amount'], /^-?\d{1,20}(\.\d{1,10})?$/),
      }
      break
    }
  }
  return {
    id,
    updatedAt: instant(node['updatedAt']),
    currency: currency(node['currencyCode']),
    totalRefunded: text(totalMoney['amount'], /^-?\d{1,20}(\.\d{1,10})?$/),
    refunds,
    saleTransaction,
  }
}

function toOrderTags(value: unknown, expectedId: string): OrderTagsState {
  const node = json(value)
  const id = text(node['id'], orderGid)
  if (id !== expectedId) throw new ShopifyError('invalid')
  const rawTags = list(node['tags'])
  const tags = [...new Set(rawTags.map((entry) => text(entry, /^[^\x00-\x1f]{1,255}$/)))].sort()
  return { id, tags, updatedAt: instant(node['updatedAt']) }
}

/**
 * Explicit write-capable Shopify adapter bound to one shop. Supports either a static Admin API
 * token or Shopify Dev Dashboard client-credentials exchange. Never leaks credentials or raw replies.
 */
export function openShopActions(
  options: {
    host: string
    shopId: string
    deadlineMs: number
    signal?: AbortSignal
  } & ShopAuth,
): ShopActions {
  const { host, shopId, deadlineMs, signal: caller } = options
  const hasStatic = 'token' in options
  if (
    !/^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/.test(host) ||
    !shopGid.test(shopId) ||
    !Number.isInteger(deadlineMs) ||
    deadlineMs < 1 ||
    deadlineMs > 120_000 ||
    (hasStatic
      ? !/^[\x21-\x7e]{1,512}$/.test(options.token)
      : !/^[\x21-\x7e]{1,512}$/.test(options.clientId) ||
        !/^[\x21-\x7e]{1,512}$/.test(options.clientSecret))
  )
    throw new ShopifyError('configuration')

  const endpoint = `https://${host}/admin/api/${version}/graphql.json`
  const tokenEndpoint = `https://${host}/admin/oauth/access_token`
  let cached: { token: string; expiresAt: number } | undefined

  const start = () => {
    const deadline = AbortSignal.timeout(deadlineMs)
    return caller ? AbortSignal.any([caller, deadline]) : deadline
  }

  async function resolveToken(signal: AbortSignal): Promise<string> {
    if (hasStatic) return options.token
    if (cached && Date.now() < cached.expiresAt) return cached.token
    try {
      const response = await fetch(tokenEndpoint, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: options.clientId,
          client_secret: options.clientSecret,
        }),
      })
      if (response.status !== 200) {
        await response.body?.cancel()
        if (response.status === 400 || response.status === 401 || response.status === 403)
          throw new ShopifyError('denied')
        throw new ShopifyError(response.status === 429 ? 'throttled' : 'unavailable')
      }
      const parsed = json(JSON.parse(await readText(response)))
      const access = text(parsed['access_token'], /^[\x21-\x7e]{1,512}$/)
      const expiresIn =
        typeof parsed['expires_in'] === 'number' && Number.isFinite(parsed['expires_in'])
          ? Math.max(60, Math.floor(parsed['expires_in']))
          : 3600
      cached = { token: access, expiresAt: Date.now() + Math.max(0, expiresIn - 60) * 1000 }
      return access
    } catch (error) {
      if (error instanceof ShopifyError) throw error
      if (caller?.aborted) throw new ShopifyError('cancelled')
      throw new ShopifyError(signal.aborted ? 'timeout' : 'unavailable')
    }
  }

  async function ask(query: string, variables: Json, signal: AbortSignal): Promise<Json> {
    const accessToken = await resolveToken(signal)
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': accessToken },
        body: JSON.stringify({ query, variables }),
      })
      const { status } = response
      if (status !== 200) {
        await response.body?.cancel()
        if (status === 401 || status === 403) {
          cached = undefined
          throw new ShopifyError('denied')
        }
        throw new ShopifyError(status === 429 ? 'throttled' : 'unavailable')
      }
      if (response.headers.get('X-Shopify-API-Version') !== version) {
        await response.body?.cancel()
        throw new ShopifyError('version')
      }
      return dataOf(await readText(response))
    } catch (error) {
      if (error instanceof ShopifyError) throw error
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

  async function mutateTags(
    field: 'tagsAdd' | 'tagsRemove',
    mutation: string,
    input: { orderId: string; tag: string },
  ): Promise<OrderTagsState> {
    const trimmed = input.tag.trim()
    if (!orderGid.test(input.orderId) || !tagText.test(trimmed) || trimmed !== input.tag)
      throw new ShopifyError('input')
    const signal = start()
    // Verify shop identity before sending a mutation.
    toShop(await ask(shopQuery, {}, signal))
    const data = await ask(mutation, { id: input.orderId, tags: [input.tag] }, signal)
    const result = json(data[field])
    if (list(result['userErrors'] ?? []).length > 0) throw new ShopifyError('rejected')
    if (result['node'] === null || result['node'] === undefined) throw new ShopifyError('rejected')
    return toOrderTags(result['node'], input.orderId)
  }

  return {
    async identity() {
      return toShop(await ask(shopQuery, {}, start()))
    },
    async orderTags(orderId: string) {
      if (!orderGid.test(orderId)) throw new ShopifyError('input')
      const data = await ask(orderTagsQuery, { id: orderId }, start())
      const shop = toShop(data)
      const order = data['order'] === null ? null : toOrderTags(data['order'], orderId)
      return { shop, order }
    },
    addOrderTag(input) {
      return mutateTags('tagsAdd', addTagMutation, input)
    },
    removeOrderTag(input) {
      return mutateTags('tagsRemove', removeTagMutation, input)
    },
    async orderRefunds(orderId: string) {
      if (!orderGid.test(orderId)) throw new ShopifyError('input')
      const data = await ask(orderRefundsQuery, { id: orderId }, start())
      const shop = toShop(data)
      const order = data['order'] === null ? null : toOrderRefunds(data['order'], orderId)
      return { shop, order }
    },
    async refundOrder({ orderId, amountCents, note, idempotencyKey }) {
      if (
        !orderGid.test(orderId) ||
        !Number.isInteger(amountCents) ||
        amountCents < 1 ||
        amountCents > 100_000_000 ||
        typeof note !== 'string' ||
        note.length > 255 ||
        !/^[a-zA-Z0-9-]{8,64}$/.test(idempotencyKey)
      )
        throw new ShopifyError('input')
      const signal = start()
      const current = await ask(orderRefundsQuery, { id: orderId }, signal)
      toShop(current)
      if (current['order'] === null) throw new ShopifyError('rejected')
      const order = toOrderRefunds(current['order'], orderId)
      const sale = order.saleTransaction
      if (!sale) throw new ShopifyError('rejected')
      const amount = (amountCents / 100).toFixed(2)
      const data = await ask(
        refundOrderMutation,
        {
          key: idempotencyKey,
          input: {
            orderId,
            note,
            notify: false,
            transactions: [
              {
                orderId,
                amount,
                kind: 'REFUND',
                gateway: sale.gateway,
                parentId: sale.id,
              },
            ],
          },
        },
        signal,
      )
      const result = json(data['refundCreate'])
      if (list(result['userErrors'] ?? []).length > 0) throw new ShopifyError('rejected')
      if (result['refund'] === null || result['refund'] === undefined)
        throw new ShopifyError('rejected')
      return toRefundEntry(result['refund'])
    },
  }
}
