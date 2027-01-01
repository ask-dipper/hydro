import assert from 'node:assert/strict'
import { test } from 'node:test'
import { delegated, delegatedWorkspace, helper } from './support/agent.ts'
import { field, id, until } from './support/flow.ts'
import { publish, sign } from './support/changes.ts'
import { refused, result } from './support/headless.ts'
import { request } from './support/workspace.ts'
import { withInput } from './support/input.ts'

type App = Awaited<ReturnType<typeof delegated>>
const noApproval = () => {
  const files: Record<string, unknown> = delegatedWorkspace()
  delete files['review']
  return files
}
const when = { field: 'amount_cents', lte: 5000 }

async function grant(f: App, identity = f.as()) {
  const run = await f.agentStart(request(5000, 'first'), undefined, identity)
  const pending = await f.pending(run, 'maya')
  const reply = await sign(f, 'maya', 'confirmation.decide', {
    id: id(field(pending, 'request'), 'id'),
    choice: 'approve',
    always: { when },
  })
  assert.deepEqual(result(reply), { run })
  for (const term of [
    'helper',
    'test.refund',
    'connection/shop',
    'sandbox',
    'amount_cents',
    '5000',
    'misleading content',
  ]) {
    assert.ok(reply.stderr.includes(term))
  }
  const grants = await f.get('maya', 'confirmation.grants')
  assert.ok(Array.isArray(grants))
  assert.equal(grants.length, 1)
  assert.partialDeepStrictEqual(grants[0], {
    person: 'maya',
    agent: 'helper',
    action: 'test.refund',
    account: 'sandbox',
    field: when.field,
    ceiling: when.lte,
    created_from: run,
    grant_id: identity.grant,
  })
  const allowance = id(grants[0], 'allowance')
  assert.partialDeepStrictEqual(await f.get('maya', 'audit.list', { run }), [
    {
      operation: 'confirmation.always',
      actor: 'person/maya',
      outcome: 'granted',
      target: 'allowance/' + allowance,
    },
  ])
  return { run, allowance }
}

test('an input waits for a person and a separate confirmation even under a standing allowance', async (t) => {
  const files = noApproval()
  const f = await delegated(files)
  t.after(f.close)
  const { run: first } = await grant(f)
  await f.wait(first, 'succeeded')
  await Promise.all([f.login('admin'), f.login('leo')])
  const w = withInput()
  await publish(f, { put: [w.refund_order, w.responders] })
  const run = await f.agentStart(request(3000, 'more'))
  const ask = await f.pending(run, 'leo')
  const body = { id: id(field(ask, 'request'), 'id'), answer: { destination: 'from the step' } }
  assert.partialDeepStrictEqual(await f.agentCall('input.answer', body, undefined, f.as('leo')), {
    ok: false,
    code: 'forbidden',
  })
  assert.deepEqual(result(await sign(f, 'leo', 'input.answer', body)), { run })
  const pending = await f.pending(run, 'maya')
  const idOf = id(field(pending, 'request'), 'id')
  assert.partialDeepStrictEqual(pending, {
    request: { kind: 'confirmation' },
    intent: { input: body.answer },
  })
  refused(
    await sign(f, 'maya', 'confirmation.decide', { id: idOf, choice: 'approve', always: { when } }),
    'blocked',
  )
  await f.decide(pending, 'maya', 'reject')
  assert.partialDeepStrictEqual(await f.wait(run, 'failed'), { attempts: 0 })
  assert.equal(f.receiver.attempts.length, 1)
})

test('standing permission covers the limit, not another person, grant, larger amount or an earlier question', async (t) => {
  const f = await delegated(noApproval())
  t.after(f.close)
  const before = await f.agentStart(request(4000, 'before'))
  await f.pending(before, 'maya')
  const { run, allowance } = await grant(f)
  await f.wait(run, 'succeeded')
  await f.restart()
  const exact = await f.agentStart(request(5000, 'within'))
  await f.wait(exact, 'succeeded')
  assert.partialDeepStrictEqual(await f.get('maya', 'audit.list', { run: exact }), [
    {
      actor: 'agent/helper',
      represented: 'person/maya',
      operation: 'confirmation.always',
      outcome: 'used',
      target: 'allowance/' + allowance,
    },
  ])
  const above = await f.agentStart(request(5001, 'above'))
  const boundary = await until(
    () => f.show(above),
    (value) => field(value, 'state') !== 'queued',
  )
  assert.partialDeepStrictEqual(boundary, { state: 'waiting', reason: 'confirmation', attempts: 0 })
  const other = await f.agentStart(request(4000, 'person'), undefined, f.as('leo'))
  const external = await f.external('maya', ['run.start'])
  const outside = await f.agentStart(request(4000, 'client'), undefined, external)
  await f.login('leo')
  for (const id of [before, above, other, outside]) {
    assert.partialDeepStrictEqual(await f.pending(id, id === other ? 'leo' : 'maya'), {
      request: { kind: 'confirmation' },
    })
  }
  refused(await f.call('leo', 'confirmation.grants', { person: 'maya' }), 'forbidden')
  refused(await sign(f, 'leo', 'confirmation.revoke', { allowance }), 'forbidden')
  result(await sign(f, 'maya', 'confirmation.revoke', { allowance }))
  assert.deepEqual(await f.get('maya', 'confirmation.grants'), [])
  await f.pending(await f.agentStart(request(4000, 'after')), 'maya')
  assert.equal(f.receiver.accepted.length, 2)
  assert.equal(f.receiver.attempts.length, 2)
})

test('core 5b: even a standing grant asks again about the same order, including concurrent calls', async (t) => {
  const f = await delegated(noApproval())
  t.after(f.close)
  const { run } = await grant(f)
  await f.wait(run, 'succeeded')
  const pair = await Promise.all([f.agentStart(request()), f.agentStart(request())])
  const done = await until(
    () => Promise.all(pair.map((run) => f.show(run))),
    (items) => items.some((item) => field(item, 'state') === 'succeeded'),
  )
  const first = done.findIndex((item) => field(item, 'state') === 'succeeded')
  const completed = pair[first] ?? assert.fail()
  const later = pair[1 - first] ?? assert.fail()
  await f.wait(completed, 'succeeded')
  const item = await f.pending(later, 'maya')
  assert.partialDeepStrictEqual(item, {
    request: { kind: 'confirmation' },
    earlier: [{ run: completed, input: request().input }],
  })
  await f.restart()
  assert.deepEqual(await f.inbox('maya'), [item])
  const independent = await f.agentStart(request(4000, 'unrelated'))
  await f.wait(independent, 'succeeded')
  assert.equal(f.receiver.accepted.length, 3)
  await f.decide(item, 'maya')
  await f.wait(later, 'succeeded')
  const different = await f.agentStart(request(2000))
  const second = await f.pending(different, 'maya')
  assert.partialDeepStrictEqual(second, {
    intent: { input: request(2000).input },
    earlier: [{ input: request().input }, { input: request().input }],
  })
  await f.decide(second, 'maya', 'reject')
  await f.wait(different, 'failed')
  assert.equal(f.receiver.accepted.length, 4)
})

test('an intervening refund can require a second standing decision for the same run', async (t) => {
  const f = await delegated()
  t.after(f.close)
  const { run, allowance } = await grant(f)
  const firstReview = await f.pending(run)
  const other = id(await f.get('maya', 'run.start', request(1000, 'first')))
  await f.decide(await f.pending(other))
  await f.wait(other, 'succeeded')
  await f.decide(firstReview)
  const changed = await f.pending(run, 'maya')
  assert.partialDeepStrictEqual(changed, { earlier: [{ run: other }] })
  const renewed = await sign(f, 'maya', 'confirmation.decide', {
    id: id(field(changed, 'request'), 'id'),
    choice: 'approve',
    always: { when: { ...when, lte: 6000 } },
  })
  assert.deepEqual(result(renewed), { run })
  const active = await f.get('maya', 'confirmation.grants')
  assert.ok(Array.isArray(active))
  assert.equal(active.length, 1)
  assert.notEqual(id(active[0], 'allowance'), allowance)
  assert.partialDeepStrictEqual(active[0], { created_from: run, ceiling: 6000 })
  await f.decide(await f.pending(run))
  await f.wait(run, 'succeeded')
  assert.equal(f.receiver.accepted.length, 2)
})

test('new blocks govern existing grants, even during a wait for an independent approval', async (t) => {
  const f = await delegated()
  t.after(f.close)
  await f.login('admin')
  const { run } = await grant(f)
  assert.equal(f.receiver.attempts.length, 0)
  await f.decide(await f.pending(run))
  await f.wait(run, 'succeeded')
  const next = await f.agentStart(request(4000))
  await f.pending(next)
  const block = {
    kind: 'policy',
    name: 'ask',
    applies_to: ['confirmation.always'],
    on: ['connection/shop'],
    rule: { block: true },
  }
  await publish(f, { put: [block] })
  const forced = await f.pending(next, 'maya')
  assert.deepEqual(await f.inbox(), [])
  const fresh = await f.agentStart(request(4000, 'new'))
  const item = await f.pending(fresh, 'maya')
  refused(
    await sign(f, 'maya', 'confirmation.decide', {
      id: id(field(item, 'request'), 'id'),
      choice: 'approve',
      always: { when },
    }),
    'blocked',
  )
  await f.decide(forced, 'maya')
  await f.pending(next)
  assert.equal(f.receiver.attempts.length, 1)
  await f.decide(await f.pending(next))
  await f.wait(next, 'succeeded')
  assert.equal(f.receiver.accepted.length, 2)
})

test('grant belongs to exactly one outside delegation; editing then restoring the agent cannot revive it', async (t) => {
  const f = await delegated(noApproval())
  t.after(f.close)
  await f.login('admin')
  const as = await f.external('maya', ['run.start'])
  const { run } = await grant(f, as)
  await f.wait(run, 'succeeded')
  const later = await f.agentStart(request(4000, 'second'), undefined, as)
  await f.wait(later, 'succeeded')
  const other = await f.external('maya', ['run.start'])
  await f.pending(await f.agentStart(request(4000, 'new-client'), undefined, other), 'maya')
  await f.pending(await f.agentStart(request(4000, 'internal')), 'maya')
  await publish(f, { put: [{ ...helper, instructions: 'New instructions' }] })
  assert.deepEqual(await f.get('maya', 'confirmation.grants'), [])
  await publish(f, { put: [helper] })
  await f.pending(await f.agentStart(request(4000, 'after'), undefined, as), 'maya')
  assert.equal(f.receiver.accepted.length, 2)
})
