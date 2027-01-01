import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { test, type TestContext } from 'node:test'
import { inspect } from 'node:util'
import { openShop, ShopifyError } from '../src/shopify.ts'

// Nothing here reaches Shopify. `fetch` accepts only the one expected address and sends the
// otherwise untouched request to a loopback server, so redirects, limits and aborts are real.
const host = 'dipper-test.myshopify.com'
const endpoint = `https://${host}/admin/api/2026-10/graphql.json`
const token = 'shpat_canary-token'
const shopId = 'gid://shopify/Shop/101'
const leak = 'canary-private-text'

const day = 86_400_000
const at = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z')
const until = Math.floor(Date.now() / day) * day - day
const from = until - 7 * day
const range = { from: at(from), until: at(until), maxOrders: 1000 }

const shop = {
  id: shopId,
  ianaTimezone: 'America/New_York',
  currencyCode: 'USD',
  plan: { partnerDevelopment: true },
}
const read = { id: shopId, timezone: 'America/New_York', currency: 'USD', development: true }
const node = (id: number, more: object = {}) => ({
  id: `gid://shopify/Order/${id}`,
  processedAt: at(from + 60_000),
  updatedAt: at(from + 120_000),
  cancelledAt: null,
  attribution: { handle: 'web' },
  test: true,
  currentSubtotalPriceSet: { shopMoney: { amount: '50.00', currencyCode: 'USD' } },
  ...more,
})
const nodes = (first: number, count: number) =>
  Array.from({ length: count }, (_, index) => node(first + index))
const page = (list: unknown, endCursor: unknown = null, more: object = {}) => ({
  data: { shop, orders: { nodes: list, pageInfo: { hasNextPage: endCursor !== null, endCursor } } },
  ...more,
})

type Reply = (response: ServerResponse) => void
const send =
  (body: unknown, status = 200, headers: object = {}): Reply =>
  (response) => {
    response.writeHead(status, { 'X-Shopify-API-Version': '2026-10', ...headers })
    response.end(typeof body === 'string' ? body : JSON.stringify(body))
  }

type Sent = { method: string | undefined; url: string | undefined; token: unknown; body: Body }
type Body = { query: string; variables: Record<string, unknown> }
const isBody = (value: unknown): value is Body =>
  typeof value === 'object' && value !== null && 'query' in value && 'variables' in value

async function listen(
  t: TestContext,
  handle: (...args: [IncomingMessage, ServerResponse]) => void,
) {
  const server = createServer(handle)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert(address && typeof address === 'object')
  return `http://127.0.0.1:${address.port}`
}

/** Answers each request with the next reply. An unexpected extra request gets a 500. */
async function shopify(t: TestContext, ...replies: Reply[]) {
  const sent: Sent[] = []
  const origin = await listen(t, (request, response) => {
    let raw = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => (raw += chunk))
    request.on('end', () => {
      const body: unknown = JSON.parse(raw)
      assert(isBody(body))
      const { method, url, headers } = request
      sent.push({ method, url, token: headers['x-shopify-access-token'], body })
      const reply = replies.shift() ?? send('', 500)
      reply(response)
    })
  })
  const real = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
    assert.equal(url, endpoint)
    return real(origin + new URL(endpoint).pathname, init)
  })
  return sent
}

const open = (more: Partial<Parameters<typeof openShop>[0]> = {}) =>
  openShop({ host, token, shopId, deadlineMs: 5000, ...more })

/** Checks the code, and that nothing private is reachable from the error. */
const fails = (code: ShopifyError['code']) => (error: unknown) => {
  assert(error instanceof ShopifyError, inspect(error))
  assert.equal(error.code, code)
  assert.equal(error.cause, undefined)
  assert.doesNotMatch(inspect(error, { depth: null, showHidden: true }), /canary/)
  return true
}

test('identity sends one fixed read and returns only the verified shop', async (t) => {
  const sent = await shopify(t, send({ data: { shop: { ...shop, email: leak } } }))
  assert.deepEqual(await open().identity(), read)
  assert.equal(sent.length, 1)
  assert.equal(sent[0]?.method, 'POST')
  assert.equal(sent[0]?.token, token)
  assert.match(sent[0]?.body.query ?? '', /^query DipperShop \{ shop \{/)
  assert.deepEqual(sent[0]?.body.variables, {})
})

test('orders reads every page, then sorts by exact time and numeric ID', async (t) => {
  const tie = at(from + 5000)
  const later = tie.replace('Z', '.000000002Z')
  const sooner = tie.replace('Z', '.000000001Z')
  const sent = await shopify(
    t,
    send(
      page(
        [
          node(9, { processedAt: later }),
          node(10, { processedAt: tie }),
          node(11, { processedAt: sooner }),
        ],
        'cursor-1',
      ),
    ),
    send(
      page([
        node(100, { processedAt: tie, cancelledAt: at(until), test: false, email: leak }),
        node(20, { processedAt: tie }),
      ]),
    ),
  )
  const result = await open().orders(range)
  assert.deepEqual(result.shop, read)
  assert.deepEqual(
    result.orders.map((order) => order.id.split('/').at(-1)),
    ['10', '20', '100', '11', '9'],
  )
  assert.deepEqual(result.orders[2], {
    id: 'gid://shopify/Order/100',
    processedAt: tie,
    updatedAt: at(from + 120_000),
    cancelledAt: at(until),
    channel: 'web',
    test: false,
    currentSubtotal: { amount: '50.00', currency: 'USD' },
  })
  const query = `processed_at:>='${range.from}' processed_at:<'${range.until}'`
  assert.deepEqual(
    sent.map(({ body }) => body.variables),
    [
      { first: 100, after: null, query },
      { first: 100, after: 'cursor-1', query },
    ],
  )
  assert.match(sent[0]?.body.query ?? '', /sortKey: ID/)
  assert.doesNotMatch(
    sent[0]?.body.query ?? '',
    /mutation|customer|address|email|phone|name|note|tags/i,
  )
})

test('money stays an exact decimal string', async (t) => {
  const priced = (amount: unknown) =>
    page([node(1, { currentSubtotalPriceSet: { shopMoney: { amount, currencyCode: 'JPY' } } })])
  const exact = '90071992547409931.10'
  await shopify(
    t,
    send(priced(exact)),
    ...[50, '5e1', '', '1,000', ' 1', null].map((a) => send(priced(a))),
  )
  const { orders } = await open().orders(range)
  assert.deepEqual(orders[0]?.currentSubtotal, { amount: exact, currency: 'JPY' })
  for (let i = 0; i < 6; i++) await assert.rejects(open().orders(range), fails('invalid'))
})

test('the interval includes its start and excludes its end', async (t) => {
  const processed = (processedAt: string) => send(page([node(1, { processedAt })]))
  await shopify(
    t,
    processed(at(from)),
    processed(at(until - 1000).replace('Z', '.999999999Z')),
    processed(at(until)),
    processed(at(from - 1000).replace('Z', '.999999999Z')),
  )
  assert.equal((await open().orders(range)).orders.length, 1)
  assert.equal((await open().orders(range)).orders.length, 1)
  await assert.rejects(open().orders(range), fails('invalid'))
  await assert.rejects(open().orders(range), fails('invalid'))
})

test('an empty interval is a successful read', async (t) => {
  await shopify(t, send(page([])))
  assert.deepEqual((await open().orders(range)).orders, [])
})

test('a limit is exact, and one order more is an error instead of a partial answer', async (t) => {
  const sent = await shopify(
    t,
    send(page(nodes(1, 100), 'a')),
    send(page(nodes(101, 50))),
    send(page(nodes(1, 100), 'a')),
    send(page(nodes(101, 50), 'b')),
    send(page(nodes(1, 3))),
  )
  assert.equal((await open().orders({ ...range, maxOrders: 150 })).orders.length, 150)
  assert.equal(sent[1]?.body.variables['first'], 50)
  await assert.rejects(open().orders({ ...range, maxOrders: 150 }), fails('too_many'))
  await assert.rejects(open().orders({ ...range, maxOrders: 2 }), fails('invalid'))
  assert.equal(sent.length, 5)
})

test('1000 orders fit, and endless short pages stop', async (t) => {
  const full = Array.from({ length: 10 }, (_, i) =>
    send(page(nodes(i * 100 + 1, 100), i < 9 ? `c${i}` : null)),
  )
  const short = Array.from({ length: 30 }, (_, i) => send(page(nodes(i + 1, 1), `s${i}`)))
  const sent = await shopify(t, ...full, ...short)
  assert.equal((await open().orders(range)).orders.length, 1000)
  await assert.rejects(open().orders(range), fails('too_many'))
  assert.equal(sent.length, 30)
})

test('a page that repeats, stalls or changes shop fails the whole read', async (t) => {
  const other = (more: object) => ({
    data: { ...page([node(2)]).data, shop: { ...shop, ...more } },
  })
  const second: [ShopifyError['code'], unknown][] = [
    ['changed', page([node(1)])],
    ['invalid', page([], 'again')],
    ['invalid', page([node(2)], '')],
    ['invalid', page([node(2)], 7)],
    ['wrong_shop', other({ id: 'gid://shopify/Shop/102' })],
    ['changed', other({ ianaTimezone: 'Europe/Paris' })],
    ['changed', other({ currencyCode: 'EUR' })],
    ['changed', other({ plan: { partnerDevelopment: false } })],
    ['rejected', { ...page([node(2)]), errors: [{ message: leak }] }],
  ]
  for (const [code, body] of second) {
    t.mock.restoreAll()
    const sent = await shopify(t, send(page([node(1)], 'next')), send(body))
    await assert.rejects(open().orders(range), fails(code), JSON.stringify(body))
    assert.equal(sent.length, 2)
  }
})

test('errors and search warnings are refused even next to data', async (t) => {
  const error = (code?: string) =>
    page([node(1)], null, { errors: [{ message: leak, extensions: { code } }] })
  const search = (value: unknown) => page([node(1)], null, { extensions: { search: value } })
  const cases: [ShopifyError['code'], unknown][] = [
    ['throttled', error('THROTTLED')],
    ['denied', error('ACCESS_DENIED')],
    ['rejected', error('MAX_COST_EXCEEDED')],
    ['rejected', error()],
    ['rejected', page([node(1)], null, { errors: [] })],
    ['rejected', page([node(1)], null, { errors: leak })],
    ['rejected', search([{ path: ['orders'], warnings: [{ field: leak, message: leak }] }])],
    ['invalid', search({ warnings: [] })],
    ['invalid', search([{ warnings: leak }])],
  ]
  for (const [code, body] of cases) {
    t.mock.restoreAll()
    await shopify(t, send(body))
    await assert.rejects(open().orders(range), fails(code), JSON.stringify(body))
  }
  t.mock.restoreAll()
  await shopify(t, send(search([{ path: ['orders'], warnings: [] }, { path: ['orders'] }])))
  assert.equal((await open().orders(range)).orders.length, 1)
})

test('HTTP failures stop after one attempt and hide the body', async (t) => {
  const cases: [ShopifyError['code'], Reply][] = [
    ['denied', send(leak, 401)],
    ['denied', send(leak, 403)],
    ['throttled', send(leak, 429)],
    ['unavailable', send(leak, 402)],
    ['unavailable', send(leak, 404)],
    ['unavailable', send(leak, 500)],
    ['unavailable', send(page([]), 201)],
    ['version', send(page([]), 200, { 'X-Shopify-API-Version': '2027-01' })],
    ['invalid', send('')],
    ['invalid', send(`<html>${leak}`)],
    ['invalid', send('null')],
    ['invalid', send({})],
    ['unavailable', (response) => response.destroy()],
    [
      'unavailable',
      (response) => {
        response.writeHead(200, { 'X-Shopify-API-Version': '2026-10', 'Content-Length': 5000 })
        response.write(JSON.stringify(page([node(1)])), () => response.destroy())
      },
    ],
  ]
  for (const [index, [code, reply]] of cases.entries()) {
    t.mock.restoreAll()
    const sent = await shopify(t, reply)
    await assert.rejects(open().orders(range), fails(code), `case ${index}`)
    assert.equal(sent.length, 1)
  }
})

test('a missing version header is refused', async (t) => {
  await shopify(t, (response) => response.end(JSON.stringify(page([]))))
  await assert.rejects(open().orders(range), fails('version'))
})

test('a redirect never carries the token to another host', async (t) => {
  let reached = 0
  const other = await listen(t, (_, response) => {
    reached++
    send(page([]))(response)
  })
  for (const status of [301, 302, 303, 307, 308]) {
    t.mock.restoreAll()
    await shopify(t, send('', status, { Location: other }))
    await assert.rejects(open().orders(range), fails('unavailable'))
  }
  assert.equal(reached, 0)
})

test('an endless reply is cut off by size', async (t) => {
  let closed: Promise<void> | undefined
  await shopify(t, (response) => {
    closed = new Promise((done) => response.on('close', done))
    response.writeHead(200, { 'X-Shopify-API-Version': '2026-10' })
    const more = () => {
      while (!response.destroyed && response.write(leak.repeat(1000)));
      response.once('drain', more)
    }
    more()
  })
  await assert.rejects(open({ deadlineMs: 20_000 }).orders(range), fails('invalid'))
  await closed
})

test('one deadline covers all pages, and the caller can cancel', async (t) => {
  const slow =
    (body: unknown): Reply =>
    (response) =>
      void setTimeout(() => send(body)(response), 150)
  const sent = await shopify(
    t,
    ...Array.from({ length: 20 }, (_, i) => slow(page([node(i + 1)], `c${i}`))),
  )
  await assert.rejects(open({ deadlineMs: 400 }).orders(range), fails('timeout'))
  assert(sent.length < 20)

  t.mock.restoreAll()
  const stop = new AbortController()
  // The headers arrive, then the body stalls until the caller gives up.
  await shopify(t, (response) => {
    response.writeHead(200, { 'X-Shopify-API-Version': '2026-10' })
    response.write('{')
    setTimeout(() => stop.abort(new Error(leak)), 50)
  })
  await assert.rejects(open({ signal: stop.signal }).orders(range), fails('cancelled'))

  t.mock.restoreAll()
  const none = await shopify(t)
  await assert.rejects(open({ signal: stop.signal }).identity(), fails('cancelled'))
  assert.equal(none.length, 0)
})

test('malformed shops and orders are refused', async (t) => {
  const shops: [ShopifyError['code'], object][] = [
    ['wrong_shop', { id: 'gid://shopify/Shop/1010' }],
    ['invalid', { id: '101' }],
    ['invalid', { ianaTimezone: 'Mars/Olympus' }],
    ['invalid', { ianaTimezone: '-05:00' }],
    ['invalid', { currencyCode: 'usd' }],
    ['invalid', { plan: null }],
    ['invalid', { plan: { partnerDevelopment: 'true' } }],
  ]
  for (const [code, more] of shops) {
    t.mock.restoreAll()
    await shopify(t, send({ data: { shop: { ...shop, ...more } } }))
    await assert.rejects(open().identity(), fails(code), JSON.stringify(more))
  }
  const orders: unknown[] = [
    null,
    node(1, { id: 'gid://shopify/DraftOrder/1' }),
    node(1, { id: 1 }),
    node(1, { processedAt: null }),
    node(1, { processedAt: '2026-02-30T00:00:00Z' }),
    node(1, { updatedAt: at(from).replace('Z', '') }),
    node(1, { cancelledAt: undefined }),
    node(1, { test: undefined }),
    node(1, { attribution: null }),
    node(1, { attribution: { handle: 'unverified!' } }),
    node(1, { currentSubtotalPriceSet: null }),
    node(1, { currentSubtotalPriceSet: { shopMoney: { amount: '1.00', currencyCode: null } } }),
  ]
  for (const order of orders) {
    t.mock.restoreAll()
    await shopify(t, send(page([order])))
    await assert.rejects(open().orders(range), fails('invalid'), JSON.stringify(order))
  }
  t.mock.restoreAll()
  await shopify(t, send(page({ 0: node(1) })))
  await assert.rejects(open().orders(range), fails('invalid'))
})

test('an unsafe address, token or interval sends nothing', async (t) => {
  const sent = await shopify(t)
  for (const wrong of [
    'example.com',
    'dipper-test.myshopify.com.example.com',
    'example.com/x.myshopify.com',
    'user@dipper-test.myshopify.com',
    'a.b.myshopify.com',
    '.myshopify.com',
    host + ':8443',
    host + '\n',
    'https://' + host,
    host.toUpperCase(),
  ])
    assert.throws(() => open({ host: wrong }), fails('configuration'), wrong)
  for (const wrong of ['', 'canary token', 'canary\r\nX-Other: 1', 'canary-é'])
    assert.throws(() => open({ token: wrong }), fails('configuration'))
  for (const wrong of ['101', 'gid://shopify/Order/101', shopId + '?x'])
    assert.throws(() => open({ shopId: wrong }), fails('configuration'))
  for (const wrong of [0, -1, 1.5, NaN, Infinity, 120_001])
    assert.throws(() => open({ deadlineMs: wrong }), fails('configuration'))

  const tomorrow = Math.floor(Date.now() / day) * day + day
  for (const wrong of [
    { from: range.until },
    { from: at(until + 1000) },
    { from: at(until - 14 * day - 1000) },
    { from: at(until - 70 * day), until: at(until - 65 * day) },
    { until: at(tomorrow) },
    { from: range.from.slice(0, 10) },
    { from: range.from.replace('Z', '+00:00') },
    { from: range.from.replace('Z', '.500Z') },
    { from: `${range.from}' OR name:'x` },
    { maxOrders: 0 },
    { maxOrders: 1001 },
    { maxOrders: 1.5 },
  ])
    await assert.rejects(
      open().orders({ ...range, ...wrong }),
      fails('input'),
      JSON.stringify(wrong),
    )
  assert.equal(sent.length, 0)
})

test('14 whole days are allowed, and the reader does not expose its token', async (t) => {
  await shopify(t, send(page([])))
  const reader = open()
  await reader.orders({ ...range, from: at(until - 14 * day) })
  assert.doesNotMatch(inspect(reader, { depth: null, showHidden: true }), /canary/)
  assert.equal(JSON.stringify(reader), '{}')
})

test('a date that does not exist is not read as a nearby one', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-10T00:00:00Z') })
  const sent = await shopify(t, send(page([])))
  const interval = { until: '2026-03-05T00:00:00Z', maxOrders: 1 }
  await assert.rejects(open().orders({ ...interval, from: '2026-02-30T00:00:00Z' }), fails('input'))
  await open().orders({ ...interval, from: '2026-02-28T00:00:00.000Z' })
  assert.equal(sent.length, 1)
})
