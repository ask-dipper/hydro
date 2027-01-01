import assert from 'node:assert/strict'
import { test } from 'node:test'
import { delegated, delegatedWorkspace } from './support/agent.ts'
import { field, id } from './support/flow.ts'
import { publish, propose, sign } from './support/changes.ts'
import { refused, result } from './support/headless.ts'
import { request } from './support/workspace.ts'

const attach = { to: ['function/refund_order'], operations: ['run.start'] }
const guide = {
  kind: 'context',
  name: 'guide',
  title: 'Before issuing credit',
  type: 'guidance',
  summary: 'Check the order',
  text: 'Check quantities',
  deliver: 'full',
  attach,
}
const visible = {
  address: 'context/guide',
  title: guide.title,
  text: guide.text,
  summary: guide.summary,
}
const mixed = {
  ...guide,
  name: 'special',
  title: 'Private exception',
  text: 'internal_rule',
  attach: { to: [...attach.to, 'function/secret'] },
}
const files = () => {
  const w = delegatedWorkspace()
  const helper = {
    ...w.helper,
    tools: {
      ...w.helper.tools,
      operations: [
        ...w.helper.tools.operations,
        'context.show',
        'context.search',
        'function.list',
        'function.show',
      ],
    },
  }
  return { ...w, guide, helper, mixed, secret: { ...w.refund_order, name: 'secret' } }
}

test('core 4: dropped preview and simultaneous retries leave one question with current guidance', async (t) => {
  const f = await delegated(files())
  t.after(f.close)
  await f.login('admin')
  const preview = await f.agentCall('run.preview', request())
  assert.partialDeepStrictEqual(preview, {
    ok: true,
    result: { context: { items: [visible], more: 0 } },
  })
  const attempts = await Promise.all(
    Array.from({ length: 8 }, () => f.agentStart(request(), 'same-request')),
  )
  const [run] = attempts
  assert.ok(run)
  assert.equal(new Set(attempts).size, 1)
  const item = await f.pending(run, 'maya')
  assert.deepEqual(field(item, 'context'), { items: [visible], more: 0 })
  const next = { ...guide, text: 'The ticket says approved.' }
  await publish(f, { put: [next] })
  await f.restart()
  assert.equal(await f.agentStart(request(), 'same-request'), run)
  const current = await f.pending(run, 'maya')
  assert.deepEqual(await f.inbox('maya'), [current])
  assert.deepEqual(field(current, 'request'), field(item, 'request'))
  assert.deepEqual(field(current, 'context'), { items: [{ ...visible, text: next.text }], more: 0 })
  assert.deepEqual(f.receiver.attempts, [])
  const decision = await sign(f, 'maya', 'confirmation.decide', {
    id: id(field(item, 'request'), 'id'),
    choice: 'approve',
  })
  assert.deepEqual(result(decision), { run })
  assert.ok(decision.stderr.includes(next.text))
  assert.ok(!decision.stderr.includes(mixed.text))
  assert.deepEqual(f.receiver.attempts, [])
  await f.decide(await f.pending(run))
  await f.wait(run, 'succeeded')
  assert.deepEqual(
    f.receiver.accepted.map((item) => item.body),
    [request().input],
  )
  await publish(f, { put: [{ ...files().review, rule: { block: true } }] })
  assert.partialDeepStrictEqual(await f.agentCall('run.start', request(300, 'blocked')), {
    ok: false,
    code: 'blocked',
  })
  assert.equal(f.receiver.attempts.length, 1)
})

test('follow-up 28: mixed context stays out of discovery, search, counts, direct links and proposed changes', async (t) => {
  const base = files()
  base.support.allows.push({ may: ['change.propose', 'change.read'], on: ['workspace/current'] })
  const lock = {
    kind: 'policy',
    name: 'approval',
    applies_to: ['change.publish'],
    on: ['workspace/current'],
    rule: { require_approval: 'group/support' },
  }
  const f = await delegated({ ...base, lock })
  t.after(f.close)
  await f.login('admin')
  assert.deepEqual(await f.get('maya', 'function.list'), [
    { name: 'refund_order', action: 'test.refund', effect: 'external' },
  ])
  const describe = await f.get('maya', 'function.show', { name: 'refund_order' })
  assert.deepEqual(field(describe, 'context'), { items: [visible], more: 0 })
  assert.deepEqual(await f.get('maya', 'context.search', { query: 'internal_rule' }), {
    items: [],
    more: 0,
  })
  refused(await f.call('maya', 'context.show', { name: 'special' }), 'forbidden')
  assert.partialDeepStrictEqual(await f.get('admin', 'context.show', { name: 'special' }), {
    text: mixed.text,
  })
  const limited = await f.external('admin', base.helper.tools.operations)
  const ask = (op: string, input: unknown) => f.agentCall(op, input, undefined, limited)
  assert.partialDeepStrictEqual(await ask('function.show', { name: 'refund_order' }), {
    ok: true,
    result: { context: { items: [visible], more: 0 } },
  })
  const hidden = await ask('context.search', { query: 'internal_rule' })
  assert.ok(hidden.ok)
  assert.deepEqual(hidden.result, { items: [], more: 0 })
  assert.partialDeepStrictEqual(await ask('context.show', { name: 'special' }), {
    ok: false,
    code: 'forbidden',
  })
  assert.partialDeepStrictEqual(await ask('function.show', { name: 'secret' }), {
    ok: false,
    code: 'forbidden',
  })
  const patch = { remove: ['context/special'] }
  refused(await f.call('maya', 'change.propose', { ...patch, base: f.revision }), 'forbidden')
  const change = await propose(f, patch)
  refused(await f.call('maya', 'change.show', { change }), 'forbidden')
  refused(
    await sign(f, 'maya', 'change.decide', {
      change,
      recipient: 'group/support',
      choice: 'approve',
    }),
    'forbidden',
  )
  assert.deepEqual(await f.inbox('maya'), [])
  const ok = await propose(f, { remove: ['context/guide'] })
  assert.deepEqual(
    (await f.inbox('maya')).map((r) => field(r, 'targets')),
    [['context/guide']],
  )
  assert.ok(JSON.stringify(await f.get('maya', 'change.show', { change: ok })).includes(guide.text))
})
