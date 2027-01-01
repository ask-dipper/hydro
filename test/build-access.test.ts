import assert from 'node:assert/strict'
import { test } from 'node:test'
import { builds, dataWorkspace, dayRange } from './support/builds.ts'
import { propose, publish, published, sign } from './support/changes.ts'
import { field, id, until } from './support/flow.ts'
import { refused, result } from './support/headless.ts'
import { helper } from './support/agent.ts'
import { enroll } from './support/mcp.ts'
import { order } from './support/shopify.ts'

const range = dayRange(1)
const policy = {
  kind: 'policy',
  name: 'review_load',
  applies_to: ['dataset.build'],
  on: ['dataset/orders'],
  rule: { require_approval: 'group/finance' },
}

test('a delegated load needs a person, then an independent reviewer, and its original live grant', async (t) => {
  const files = dataWorkspace()
  files.operations.allows.push({ may: ['agent.use'], on: ['agent/helper'] })
  const ops = ['function.list', 'function.show', 'dataset.build', 'dataset.preview', 'run.show']
  const f = await builds({
    ...files,
    policy,
    helper: { ...helper, tools: { operations: ops, functions: ['load_orders'] } },
  })
  t.after(f.close)
  f.shop.orders.push(order(1, range.start, '100.90'))
  const { outside, grant, assertPrivate } = await enroll(f, ops, '2026', ['load_orders'])
  t.after(() => outside.close())
  const read = async (name: string, input: Record<string, unknown>) => {
    const reply = await outside.callTool(name, input)
    assert.ok(reply.ok, JSON.stringify(reply.value))
    return field(reply.value, 'result')
  }
  assert.deepEqual(await read('function_list', {}), [
    { name: 'load_orders', effect: 'write', action: 'shopify.orders' },
  ])
  assert.partialDeepStrictEqual(await read('function_show', { name: 'load_orders' }), {
    definition: files.load_orders,
    account: 'demo',
  })
  const input = f.request(range)
  assert.partialDeepStrictEqual(await read('dataset_preview', input), {
    approvals: ['group/finance'],
  })
  const run = id(await read('dataset_build', { ...input, request_key: 'load' }))
  const ask = await f.pending(run, 'maya')
  assert.partialDeepStrictEqual(ask, {
    request: { kind: 'confirmation' },
    agent: 'helper',
    intent: { input: { from: range.from, until: range.until, dataset: 'orders' } },
  })
  assert.deepEqual(await f.inbox(), [])
  const answer = { id: id(field(ask, 'request'), 'id'), choice: 'approve' }
  refused(await sign(f, 'maya', 'confirmation.decide', { ...answer, always: {} }), 'invalid_input')
  await f.decide(ask, 'maya')
  const approval = await f.pending(run)
  assert.equal(f.shop.attempts.length, 0)
  assert.partialDeepStrictEqual(approval, {
    request: { kind: 'approval', recipient: 'group/finance' },
  })
  await f.decide(approval)
  assert.partialDeepStrictEqual(await f.wait(run, 'succeeded'), { attempts: 1, rows: 1 })
  const visible = await read('run_show', { run })
  assert.equal(field(visible, 'reason'), 'published')
  assert.ok(!JSON.stringify(visible).includes('100.90'))
  const after = await f.inspect()
  const next = id(await read('dataset_build', { ...input, request_key: 'another' }))
  await f.decide(await f.pending(next, 'maya'), 'maya')
  await f.pending(next)
  assert.deepEqual(result(await sign(f, 'maya', 'grant.revoke', { grant })), { grant })
  assert.partialDeepStrictEqual(await f.wait(next, 'failed'), { attempts: 0, reason: 'forbidden' })
  assert.deepEqual(await f.inbox(), [])
  assert.deepEqual(await f.inspect(), after)
  assert.equal(f.shop.attempts.length, 3)
  await assertPrivate()
})

test('revoking the output grant between pages stops the reader and removes access to run counts', async (t) => {
  const files = dataWorkspace()
  const f = await builds(files)
  t.after(f.close)
  await f.login('admin')
  f.shop.pageSize = 1
  f.shop.orders.push(order(1, range.start, '50'), order(2, range.start, '100'))
  const run = await f.pause(range)
  const allowed = files.operations.allows.filter((a) => !a.may.includes('dataset.build'))
  await publish(f, { put: [{ ...files.operations, allows: allowed }] })
  f.shop.release()
  assert.partialDeepStrictEqual(await f.wait(run, 'failed', 'admin'), {
    reason: 'forbidden',
    publication: null,
  })
  refused(await f.call('maya', 'dataset.build', f.request(range)), 'forbidden')
  refused(await f.call('maya', 'run.show', { run }), 'forbidden')
  refused(await f.call('maya', 'audit.list', { run }), 'forbidden')
  assert.deepEqual(await f.get('maya', 'run.list'), [])
  assert.equal(f.shop.attempts.length, 2)
  assert.equal((await f.app.pool.query('select 1 from publication')).rowCount, 0)
})

test('a short loss of connector, output or agent access stops in-flight reads even after a revert', async (t) => {
  const { operations, ...files } = dataWorkspace()
  const tools = { operations: ['dataset.build'], functions: ['load_orders'] }
  const all = [...operations.allows, { may: ['agent.use'], on: ['agent/helper'] }]
  const role = (who: string, omit?: string) => ({
    kind: 'group',
    name: 'operators_' + who,
    members: ['person/' + who],
    allows: all
      .map(({ on, may }) => ({ on, may: may.filter((op) => op !== omit) }))
      .filter((rule) => rule.may.length),
  })
  const groups = { leo: role('leo'), sam: role('sam'), maya: role('maya') }
  const f = await builds({ ...files, ...groups, helper: { ...helper, tools } })
  t.after(f.close)
  await Promise.all([f.login('admin'), f.login('leo')])
  const { outside } = await enroll(f, tools.operations, '2026', tools.functions)
  t.after(() => outside.close())
  const requested = await outside.callTool('dataset_build', {
    ...f.request(range),
    request_key: 'from_helper',
  })
  assert.ok(requested.ok)
  const delegated = id(field(requested.value, 'result'))
  const ask = await f.pending(delegated, 'maya')
  const second = dayRange(2)
  const third = dayRange(3)
  const control = dayRange(4)
  f.shop.orders.push(
    order(1, range.start, '52'),
    order(2, second.start, '57'),
    order(3, third.start, '61'),
    order(4, control.start, '72'),
  )
  const change = await propose(f, {
    put: [role('leo', 'shopify.orders'), role('sam', 'dataset.build'), role('maya', 'agent.use')],
  })
  // Stop each shop identity response before the first order page. Lose
  // just one grant per owner, then put it back before the next page check.
  // Maya's simultaneous direct build must keep its authority.
  for (let i = 0; i < 4; i++) f.shop.next('hold')
  const [source, output, direct] = await Promise.all([
    f.get('leo', 'dataset.build', f.request(second)),
    f.get('sam', 'dataset.build', f.request(third)),
    f.start(control),
    f.decide(ask, 'maya'),
  ])
  await until(
    async () => f.shop.attempts.length,
    (n) => n === 4,
  )
  assert.deepEqual(result(await sign(f, 'admin', 'change.publish', { change })), { change })
  const lost = await published(f, change)
  await publish(f, { put: Object.values(groups) })
  assert.equal(f.shop.release(), 4, 'all four identity calls must still be open after the revert')
  for (const [run, owner] of [
    [id(source), 'leo'],
    [id(output), 'sam'],
    [delegated, 'maya'],
  ] as const) {
    const end = await until(
      () => f.show(run, 'admin'),
      (view) => field(view, 'state') !== 'running',
    )
    assert.partialDeepStrictEqual(end, {
      state: 'failed',
      reason: 'forbidden',
      owner,
      agent: owner === 'maya' ? 'helper' : null,
      access_ended: lost,
      publication: null,
      attempts: 1,
    })
  }
  const done = await f.wait(direct, 'succeeded')
  assert.partialDeepStrictEqual(done, { owner: 'maya', agent: null, rows: 1 })
  assert.deepEqual(
    f.shop.attempts.map((a) => a.kind),
    ['identity', 'identity', 'identity', 'identity', 'orders', 'orders'],
  )
  assert.equal(field(await f.inspect(), 'publication'), id(done, 'publication'))
  const fresh = await f.start(range)
  assert.partialDeepStrictEqual(await f.wait(fresh, 'succeeded'), { rows: 1 })
  assert.equal(f.shop.attempts.length, 9)
})

test('a new build policy during the last page prevents publication before fresh approval', async (t) => {
  const files = dataWorkspace()
  const f = await builds(files)
  t.after(f.close)
  await f.login('admin')
  const run = await f.pause(range, 2)
  await publish(f, { put: [policy] })
  f.shop.release()
  assert.partialDeepStrictEqual(await f.wait(run, 'failed'), {
    reason: 'blocked',
    publication: null,
  })
  assert.equal(field(await f.inspect(), 'publication'), null)
  const retry = await f.start(range)
  const pending = await f.pending(retry)
  await f.decide(pending, 'sam', 'reject')
  assert.partialDeepStrictEqual(await f.wait(retry, 'failed'), { attempts: 0, reason: 'rejected' })
  assert.equal(f.shop.attempts.length, 3)
})

test('workspace authors cannot introduce another key, column, destination or arbitrary source query', async (t) => {
  const files = dataWorkspace()
  files.operations.allows.push({ may: ['change.publish'], on: ['workspace/current'] })
  const f = await builds(files)
  t.after(f.close)
  await f.login('admin')
  const fn = files.load_orders
  const step = fn.steps[0]
  const base = f.revision
  for (const change of [
    { ...files.orders, grain: ['channel'] },
    { ...files.orders, columns: { ...files.orders.columns, email: { type: 'string' } } },
    { ...files.orders, timezone: 'Not/A_Timezone' },
    { ...fn, outputs: ['dataset/orders', 'dataset/shadow'] },
    { ...fn, steps: [{ ...step, connection: 'shop' }] },
    { ...fn, steps: [{ ...step, query: '{ shop { email } }' }] },
    { ...files.orders_source, connector: 'snowflake' },
  ])
    refused(await f.call('admin', 'change.propose', { base, put: [change] }), 'invalid_input')
  const change = await propose(f, { put: [{ ...fn, steps: [{ ...step, id: 'replace' }] }] }, 'maya')
  refused(await sign(f, 'maya', 'change.publish', { change }), 'forbidden')
  assert.partialDeepStrictEqual(await f.get('admin', 'change.show', { change }), {
    authority: true,
  })
  refused(await f.call('maya', 'run.start', { function: fn.name, input: {} }), 'forbidden')
  assert.equal(f.shop.attempts.length, 0)
  const loading = await f.pause(range, 2)
  await publish(f, { put: [{ ...files.orders, currency: 'CAD' }] })
  f.shop.release()
  assert.partialDeepStrictEqual(await f.wait(loading, 'failed'), {
    reason: 'stale',
    publication: null,
  })
  assert.equal((await f.app.pool.query('select 1 from publication')).rowCount, 0)
})
