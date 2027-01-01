import assert from 'node:assert/strict'
import { test } from 'node:test'
import { builds, dataWorkspace, dayRange } from './support/builds.ts'
import { field, id } from './support/flow.ts'
import { publish } from './support/changes.ts'
import { refused, success } from './support/headless.ts'
import { helper } from './support/agent.ts'
import { enroll } from './support/mcp.ts'
import { order } from './support/shopify.ts'

const dataset = 'orders'
const target = 'dataset/orders'
const ops = ['dataset.show', 'dataset.rows']
function workspace() {
  const files = dataWorkspace()
  files.operations.allows.push(
    { may: ['dataset.rows', 'dataset.query'], on: [target] },
    { may: ['agent.use'], on: ['agent/helper'] },
  )
  return { ...files, helper: { ...helper, tools: { operations: ops, functions: [] } } }
}

test('pages keep exact amounts, cancellation and the original source, but never mix publications', async (t) => {
  const f = await builds(workspace())
  t.after(f.close)
  const range = dayRange(2, 0)
  const day = range.from
  const at = new Date(range.start).toISOString()
  const first = order(10, at, '-90123456789012345.0000000012')
  const second = { ...order(2, at, '17389.02'), cancelledAt: at, channel: 'pos' }
  f.shop.orders.push(second, first)
  const run = await f.start(range)
  const publication = id(await f.wait(run, 'succeeded'), 'publication')
  const arg = { dataset, publication, day, limit: 1 }
  const read = (extra: object) => f.get('maya', 'dataset.rows', { ...arg, ...extra })
  const reply = success(await f.call('maya', 'dataset.rows', arg))
  const page = field(reply, 'result')
  const common = { processed_at: at, updated_at: at, currency: 'USD' }
  const one = {
    ...common,
    id: first.id,
    channel: 'web',
    cancelled_at: null,
    subtotal: first.currentSubtotal.amount,
  }
  const two = {
    ...common,
    id: second.id,
    channel: 'pos',
    cancelled_at: at,
    subtotal: '17389.0200000000',
  }
  assert.partialDeepStrictEqual(page, {
    governed: false,
    dataset,
    publication,
    day,
    source: publication,
    revision: f.revision,
    run,
    rows: 2,
    timezone: 'America/Denver',
    currency: 'USD',
    stale: false,
    next: first.id,
  })
  assert.deepEqual(field(page, 'orders'), [one])
  const rest = await read({ after: id(page, 'next') })
  assert.deepEqual(field(rest, 'orders'), [two])
  assert.equal(field(rest, 'next'), null)
  const empty = await read({ day: dayRange(1).from })
  assert.deepEqual(field(empty, 'orders'), [])
  assert.equal(field(empty, 'rows'), 0)
  refused(await f.call('maya', 'dataset.rows', { ...arg, day: dayRange(3).from }), 'not_loaded')
  for (const extra of [
    { day: '2024-02-31' },
    { day: '0000-01-01' },
    { limit: 26 },
    { after: 'invalid' },
    { limit: 0 },
    { where: 'true' },
  ])
    refused(await f.call('maya', 'dataset.rows', { ...arg, ...extra }), 'invalid_input')
  const replacement = id(await f.wait(await f.start(dayRange(1)), 'succeeded'), 'publication')
  assert.notEqual(publication, replacement)
  refused(await f.call('maya', 'dataset.rows', { ...arg, after: first.id }), 'stale')
  const latest = await read({ publication: replacement, limit: 25 })
  assert.deepEqual(field(latest, 'orders'), [one, two])
  assert.partialDeepStrictEqual(latest, { source: publication, run, publication: replacement })
  const trace = id(reply, 'trace')
  assert.deepEqual(await f.get('maya', 'audit.list', { run, trace }), [])
  await f.login('admin')
  const audit = await f.get('admin', 'audit.list', { trace })
  assert.partialDeepStrictEqual(audit, [
    { operation: 'dataset.rows', target, actor: 'person/maya', outcome: 'ok', run: null },
  ])
  const diagnostic = await f.get('maya', 'trace', { run })
  assert.ok(!JSON.stringify(diagnostic).includes(trace))
  for (const value of [first.id, second.id, one.subtotal, two.subtotal])
    assert.ok(!JSON.stringify([audit, diagnostic, f.app.logs]).includes(value))
})

test('each disclosure checks the source, explicit grant, both agent tools and all restrictions', async (t) => {
  const files = workspace()
  const f = await builds(files)
  t.after(f.close)
  const range = dayRange(1)
  f.shop.orders.push(order(1, range.start, '123.42'))
  const publication = id(await f.wait(await f.start(range), 'succeeded'), 'publication')
  const input = { dataset, publication, day: range.from }
  const read = () => f.call('maya', 'dataset.rows', input)
  const expected = field(success(await read()), 'result')
  await f.login('admin')
  refused(await f.call('admin', 'dataset.rows', input), 'forbidden')
  refused(await f.call('sam', 'dataset.rows', input), 'forbidden')
  const narrow = await enroll(f, ['dataset.rows'], '2026', [])
  t.after(() => narrow.outside.close())
  assert.equal((await narrow.outside.callTool('dataset_rows', input)).ok, false)
  const both = await enroll(f, ops, '2026', [])
  t.after(() => both.outside.close())
  const viaAgent = () => both.outside.callTool('dataset_rows', input)
  const answer = await viaAgent()
  assert.ok(answer.ok)
  assert.deepEqual(field(answer.value, 'result'), expected)
  const rowRestriction = {
    kind: 'policy',
    name: 'redaction',
    hide: [target],
    rows: { channel: 'pos' },
  }
  // Even hiding an absent channel or a column not used by the metric is a partial view.
  await publish(f, { put: [rowRestriction] })
  refused(await read(), 'forbidden')
  assert.equal((await viaAgent()).ok, false)
  await publish(f, { put: [{ kind: 'policy', name: 'redaction', hide: [target + '.updated_at'] }] })
  refused(await read(), 'forbidden')
  const guard = { kind: 'policy', name: 'redaction', rule: { block: true }, on: [target] }
  for (const op of [
    'dataset.show',
    'dataset.inspect',
    'dataset.query',
    'dataset.rows',
    'shopify.orders',
  ]) {
    await publish(f, {
      put: [
        {
          ...guard,
          applies_to: [op],
          ...(op === 'shopify.orders' && { on: ['connection/orders_source'] }),
        },
      ],
    })
    refused(await read(), 'blocked')
    if (op === 'dataset.show') refused(await f.call('maya', 'dataset.show', { dataset }), 'blocked')
  }
  const group = files.operations
  for (const op of ['dataset.inspect', 'dataset.query', 'dataset.rows', 'shopify.orders']) {
    const allows = group.allows.map((rule) => ({ ...rule, may: rule.may.filter((x) => x !== op) }))
    await publish(f, {
      put: [{ ...group, allows }],
      ...(op === 'dataset.inspect' && { remove: ['policy/redaction'] }),
    })
    refused(await read(), 'forbidden')
  }
  assert.equal((await viaAgent()).ok, false)
  await publish(f, {
    put: [{ ...files.admins, allows: [{ may: ['dataset.rows'], on: [target] }] }],
  })
  assert.deepEqual(await f.get('admin', 'dataset.rows', input), expected)
  await both.assertPrivate()
  assert.equal(f.shop.attempts.length, 3)
})
