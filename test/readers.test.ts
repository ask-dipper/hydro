import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readers, warehouseProbe } from '../packages/server/src/connectors.ts'
import { fixture, field } from './support/flow.ts'
import { refused } from './support/headless.ts'
import { shopify, providerText } from './support/shopify.ts'
import { request, workspace } from './support/workspace.ts'
import { publish } from './support/changes.ts'

const source = { kind: 'connection', name: 'orders', connector: 'shopify', account: 'demo' }
const warehouse = { ...source, name: 'store', connector: 'snowflake' }
test('pre-supported connectors do not install accounts or readers', () => {
  const { probes, sources } = readers()
  assert.equal(probes.size, 0)
  assert.equal(sources.size, 0)
})

const files = () => {
  const base = workspace()
  return {
    ...base,
    orders: source,
    store: warehouse,
    support: {
      ...base.support,
      allows: [
        ...base.support.allows,
        { may: ['connection.test'], on: ['connection/orders', 'connection/store'] },
      ],
    },
  }
}

test('only an authorized identity read reaches the shop, never a test action on the same alias', async (t) => {
  const shop = await shopify()
  t.after(shop.close)
  const f = await fixture(true, files(), undefined, shop.preload)
  t.after(f.close)
  const input = { connection: 'orders' }
  refused(await f.call('sam', 'connection.test', input), 'forbidden')
  refused(
    await f.call('maya', 'connection.test', { ...input, host: shop.account.host }),
    'invalid_input',
  )
  refused(await f.call('maya', 'connection.test', { connection: 'store' }), 'blocked')
  assert.deepEqual(shop.attempts, [])
  const good = await f.get('maya', 'connection.test', input)
  assert.deepEqual(good, {
    connection: 'connection/orders',
    account: 'demo',
    ready: true,
    shop: { development: true, timezone: 'America/Denver', currency: 'USD' },
  })
  shop.development = false
  assert.equal(
    field(field(await f.get('maya', 'connection.test', input), 'shop'), 'development'),
    false,
  )
  const failed = []
  for (const mode of ['wrong_shop', 'error', 'drop'] as const) {
    shop.next(mode)
    const reply = await f.get('maya', 'connection.test', input)
    failed.push(reply)
    assert.deepEqual(reply, { connection: 'connection/orders', account: 'demo', ready: false })
  }
  await f.login('admin')
  // Repoint a test connection to another connector without changing its name or account.
  const run = field(await f.get('maya', 'run.start', request()), 'run')
  const pending = await f.pending(String(run))
  await publish(f, { put: [{ ...workspace().shop, connector: 'shopify' }] })
  refused(await f.call('maya', 'run.start', request()), 'blocked')
  refused(await f.call('maya', 'run.preview', request()), 'blocked')
  assert.deepEqual(await f.get('maya', 'function.list'), [])
  const id = field(field(pending, 'request'), 'id')
  const decision = await f.call(
    'sam',
    'approval.decide',
    { id, choice: 'approve' },
    undefined,
    f.users.sam.password,
  )
  if (decision.code !== 0) refused(decision, 'stale')
  await f.wait(String(run), 'failed')
  assert.deepEqual(f.receiver.attempts, [])
  assert.deepEqual(
    shop.attempts,
    Array(5).fill({ kind: 'identity', authorized: true, after: null }),
  )
  const audit = (await f.app.pool.query('select * from audit_event')).rows
  const observed = f.app.logs + JSON.stringify([good, failed, audit])
  for (const value of [...Object.values(shop.account), providerText])
    assert.ok(!observed.includes(value))
})

test('a warehouse probe caches only readiness and cannot overlap another probe', async (t) => {
  const pending = Promise.withResolvers<boolean>()
  const probes: string[] = []
  const probe = warehouseProbe(async (trace) => {
    probes.push(trace)
    return pending.promise
  })
  const first = probe.check('first', 'revision')
  await assert.rejects(probe.check('second', 'revision'))
  assert.deepEqual(probes, ['first'])
  assert.equal(probe.state?.('revision'), 'unchecked')
  pending.resolve(true)
  assert.deepEqual(await first, { ready: true })
  assert.equal(probe.state?.('revision'), 'ready')
  assert.equal(probe.state?.('changed'), 'unchecked')
  const start = performance.now()
  t.mock.method(performance, 'now', () => start + 60_001)
  assert.equal(probe.state?.('revision'), 'unchecked')
})

test('a failed warehouse login reaches only allowed status readers and prints no connection settings', async (t) => {
  const f = await fixture(true, files())
  t.after(f.close)
  const settings = {
    user: 'UNRELATED_USER',
    privateKey: 'no-such-key',
    role: 'ONLY_THIS_ROLE',
    account: 'fake_server',
    host: 'wrong.invalid',
    compute: 'TEST_COMPUTE',
  }
  await f.app.stop()
  await f.app.start(f.accounts, undefined, {
    DIPPER_WAREHOUSES: JSON.stringify({ demo: settings }),
  })
  const status = async (actor: 'maya' | 'sam') => field(await f.get(actor, 'status'), 'warehouse')
  assert.equal(await status('sam'), 'not_configured')
  assert.equal(await status('maya'), 'unchecked')
  const check = { connection: 'store' }
  refused(await f.call('sam', 'connection.test', check), 'forbidden')
  const result = await f.get('maya', 'connection.test', check)
  assert.deepEqual(result, { account: 'demo', connection: 'connection/store', ready: false })
  assert.equal(await status('sam'), 'not_configured')
  assert.equal(await status('maya'), 'unavailable')
  const audit = (await f.app.pool.query('select * from audit_event')).rows
  const observed = f.app.logs + JSON.stringify([audit, result])
  for (const value of Object.values(settings)) assert.ok(!observed.includes(value))
  await f.login('admin')
  await publish(f, { put: [workspace().support] })
  assert.equal(await status('maya'), 'not_configured')
  assert.equal(field(await f.get('admin', 'status'), 'warehouse'), 'unchecked')
})
