import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { scripted } from './support/model.ts'
import { order, providerText, shopify, type Mode } from './support/shopify.ts'

const day = 86_400_000
const at = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z')
const until = Math.floor(Date.now() / day) * day - day
const from = until - 7 * day
const range = { from: at(from), until: at(until), maxOrders: 1000 }
const shop = {
  id: 'gid://shopify/Shop/101',
  timezone: 'America/Denver',
  currency: 'USD',
  development: true,
}

type Ask = { identity: true } | { orders: typeof range } | { fetch: string; init?: RequestInit }

async function fixture(t: TestContext) {
  const f = await shopify()
  t.after(f.close)
  return f
}

/**
 * Stands in for the platform server: opens the real shop reader with the settings the preload left.
 * Takes one JSON line for each question and answers it with another.
 */
function server(t: TestContext, preload: string, token?: string) {
  const reader = JSON.stringify(import.meta.resolve('../packages/connectors/src/shopify.ts'))
  const program = `
    import { createInterface } from 'node:readline'
    import { inspect } from 'node:util'
    import { openShop } from ${reader}
    const { demo } = JSON.parse(process.env.DIPPER_SHOPS)
    const token = ${JSON.stringify(token)} ?? demo.token
    const shop = openShop({ ...demo, token, deadlineMs: 10000 })
    for await (const line of createInterface({ input: process.stdin })) {
      const ask = JSON.parse(line)
      const answer = await (
        ask.identity ? shop.identity()
        : ask.orders ? shop.orders(ask.orders)
        : fetch(ask.fetch, ask.init).then((response) => response.status)
      ).catch((error) => ({ code: error.code, error: inspect(error, { depth: null }) }))
      console.log(JSON.stringify(answer))
    }`
  const child = spawn(
    process.execPath,
    ['--import', preload, '--input-type=module', '--eval', program],
    { env: { PATH: process.env['PATH'] }, stdio: ['pipe', 'pipe', 'pipe'], timeout: 20_000 },
  )
  const closed = once(child, 'close')
  t.after(async () => {
    child.kill('SIGKILL')
    await closed
  })
  let errors = ''
  child.stderr.setEncoding('utf8').on('data', (part: string) => (errors += part))
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  return {
    async ask(question: Ask): Promise<unknown> {
      child.stdin.write(JSON.stringify(question) + '\n')
      const { value, done } = await lines.next()
      assert(!done, `The child stopped: ${errors}`)
      assert.equal(errors, '')
      return JSON.parse(value)
    },
    async crash() {
      child.kill('SIGKILL')
      await closed
    },
  }
}

/** Checks the reader's error code, and that nothing private came with it. */
function fails(answer: unknown, code: string, token: string) {
  assert(typeof answer === 'object' && answer !== null && 'code' in answer, JSON.stringify(answer))
  assert.equal(answer.code, code)
  assert(!JSON.stringify(answer).includes(providerText))
  assert(!JSON.stringify(answer).includes(token))
}

async function attempted(f: { attempts: unknown[] }, count: number) {
  const deadline = Date.now() + 10_000
  while (f.attempts.length < count) {
    assert(Date.now() < deadline, 'Timed out waiting for the fixture')
    await delay(5)
  }
}

test('the real reader gets exactly the orders in its interval, a page at a time', async (t) => {
  const f = await fixture(t)
  const app = server(t, f.preload)
  assert.deepEqual(await app.ask({ identity: true }), shop)
  assert.deepEqual(await app.ask({ orders: range }), { shop, orders: [] })

  // By ID, 9 comes before 10, which text sorting would reverse.
  const inside = [
    order(10, at(from), '50.00'),
    order(9, at(from + 1000), '-1.5'),
    { ...order(11, at(from + 2000), '7'), cancelledAt: at(from + 3000), test: false },
    order(12, at(until - 1000), '0.00'),
    order(8, new Date(until - 1).toISOString(), '12.34'),
  ]
  f.orders = [...inside, order(1, at(from - 1), '1'), order(13, at(until), '1')].toReversed()
  f.pageSize = 2
  f.attempts.length = 0
  assert.deepEqual(await app.ask({ orders: range }), { shop, orders: inside })
  const cursors = f.attempts.map(({ after }) => after)
  assert.equal(cursors.length, 3)
  assert.equal(cursors[0], null)
  assert.equal(new Set(cursors).size, 3)
  assert(f.attempts.every(({ kind, authorized }) => kind === 'orders' && authorized))

  fails(await app.ask({ orders: { ...range, maxOrders: 4 } }), 'too_many', f.account.token)
  f.development = false
  assert.deepEqual(await app.ask({ identity: true }), { ...shop, development: false })
})

test('each hostile answer reaches the reader once, in the order queued', async (t) => {
  const f = await fixture(t)
  const app = server(t, f.preload)
  f.orders.push(order(1, at(from), '1'), order(2, at(from), '2'))
  f.pageSize = 1
  const hostile: [Mode, string][] = [
    ['drop', 'unavailable'],
    ['wrong_shop', 'wrong_shop'],
    ['error', 'rejected'],
    ['warning', 'rejected'],
  ]
  for (const ask of [{ identity: true } as const, { orders: range }]) {
    for (const [mode] of hostile) f.next(mode)
    for (const [, code] of hostile) fails(await app.ask(ask), code, f.account.token)
  }
  // On the first page the reader comes back to it. On the second it is sent back at once.
  f.next('repeat')
  fails(await app.ask({ orders: range }), 'changed', f.account.token)
  f.next('pass')
  f.next('repeat')
  fails(await app.ask({ orders: range }), 'changed', f.account.token)
  f.next('pass')
  f.next('wrong_shop')
  fails(await app.ask({ orders: range }), 'wrong_shop', f.account.token)
  assert.equal(f.attempts.length, 14)
  assert.deepEqual(await app.ask({ orders: range }), { shop, orders: f.orders })
})

test('a held answer keeps the shop as it was, and a crashed caller can start again', async (t) => {
  const f = await fixture(t)
  const app = server(t, f.preload)
  const before = order(1, at(from), '10')
  f.orders.push(structuredClone(before))
  f.next('hold')
  const asked = app.ask({ orders: range })
  await attempted(f, 1)
  const [first] = f.orders
  assert(first)
  first.currentSubtotal.amount = '20'
  f.orders.push(order(2, at(from), '5'))
  f.development = false
  // Another caller is not held up.
  const other = server(t, f.preload)
  const now = { shop: { ...shop, development: false }, orders: f.orders }
  assert.deepEqual(await other.ask({ orders: range }), now)
  const early = await Promise.race([asked, delay(50, 'held')])
  assert.equal(early, 'held')
  f.release()
  assert.deepEqual(await asked, { shop, orders: [before] })

  f.next('hold')
  const lost = assert.rejects(app.ask({ identity: true }), /child stopped/)
  await attempted(f, 3)
  await app.crash()
  await lost
  f.release()
  assert.deepEqual(await server(t, f.preload).ask({ orders: range }), now)

  f.next('hold')
  const cut = other.ask({ identity: true })
  await attempted(f, 5)
  await Promise.all([f.close(), f.close()])
  fails(await cut, 'unavailable', f.account.token)
})

test('a wrong token is refused, recorded, and leaves queued modes alone', async (t) => {
  const f = await fixture(t)
  f.next('drop')
  const wrong = 'shpat_another'
  const stranger = server(t, f.preload, wrong)
  fails(await stranger.ask({ identity: true }), 'denied', wrong)
  fails(await stranger.ask({ orders: range }), 'denied', wrong)
  assert.deepEqual(f.attempts, [
    { kind: 'identity', after: null, authorized: false },
    { kind: 'orders', after: null, authorized: false },
  ])
  fails(await server(t, f.preload).ask({ identity: true }), 'unavailable', f.account.token)
})

test('only the exact address is intercepted, and nothing else leaves this machine', async (t) => {
  const f = await fixture(t)
  const app = server(t, f.preload)
  const init = {
    method: 'POST',
    body: '{}',
    headers: { 'x-shopify-access-token': f.account.token },
  }
  for (const url of [
    `https://${f.account.host}/admin/api/2026-07/graphql.json`,
    `https://${f.account.host}/admin/api/2026-10/graphql.json?again`,
    'https://another.myshopify.com/admin/api/2026-10/graphql.json',
    'https://fixture.myshopify.com.invalid/admin/api/2026-10/graphql.json',
    // Reserved for documentation, so nothing would answer even if the guard were broken.
    'https://192.0.2.1/',
  ]) {
    const answer = JSON.stringify(await app.ask({ fetch: url, init }))
    assert.match(answer, /another machine/)
    // The error quotes this preload's address, which must not hold the token.
    assert.match(answer, /intercept-shopify/)
    assert(!answer.includes(f.account.token))
  }
  assert.equal(f.attempts.length, 0)
})

test('it works in one server with the model fixture, whichever loads first', async (t) => {
  const f = await fixture(t)
  const model = await scripted('openai')
  t.after(model.close)
  f.orders.push(order(1, at(from), '1'))
  const entry = model.models['default']
  assert(entry)
  const init = {
    method: 'POST',
    body: '{}',
    headers: { authorization: `Bearer ${entry.apiKey}` },
  }
  for (const preloads of [
    [f.preload, model.preload],
    [model.preload, f.preload],
  ]) {
    const both = preloads.map((each) => `import ${JSON.stringify(each)}`).join('\n')
    const app = server(t, `data:text/javascript,${encodeURIComponent(both)}`)
    assert.deepEqual(await app.ask({ orders: range }), { shop, orders: f.orders })
    model.next({ text: 'Done.' })
    assert.equal(await app.ask({ fetch: 'https://api.openai.com/v1/responses', init }), 200)
    assert.match(JSON.stringify(await app.ask({ fetch: 'https://192.0.2.1/' })), /another machine/)
  }
  assert.equal(model.requests.length, 2)
})
