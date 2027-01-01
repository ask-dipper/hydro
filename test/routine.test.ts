import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, id, field, until } from './support/flow.ts'
import { propose, published, publish, sign } from './support/changes.ts'
import { refused, result } from './support/headless.ts'
import { request, workspace } from './support/workspace.ts'

function scheduled() {
  const files = workspace()
  files.support.allows.push(
    { may: ['routine.run', 'routine.read'], on: ['routine/nightly'] },
    { may: ['run.read'], on: ['function/refund_order'] },
    { may: ['change.propose', 'change.publish'], on: ['workspace/current'] },
  )
  return {
    ...files,
    service: {
      kind: 'service',
      name: 'automation',
      title: 'Test automation',
      owner: 'group/finance',
    },
    automation: {
      kind: 'group',
      name: 'automation',
      members: ['service/automation'],
      allows: [
        { may: ['run.start'], on: ['function/refund_order'] },
        { may: ['test.refund'], on: ['connection/shop'] },
      ],
    },
    nightly: {
      kind: 'routine',
      name: 'nightly',
      function: 'refund_order',
      run_as: 'service/automation',
      overlap: 'allow',
      trigger: { manual: true },
    },
  }
}
const fire = (n = 5000, order = '1042') => ({ routine: 'nightly', input: request(n, order).input })
function automatic() {
  const files: Record<string, unknown> = scheduled()
  delete files['review']
  return files
}

test('core 5b: independent routine starts serialize, and a duplicate has nobody to ask', async (t) => {
  const f = await fixture(true, automatic())
  t.after(f.close)
  const routine = async (input: unknown, key?: string) =>
    id(await f.get('maya', 'routine.run', input, key))
  refused(await f.call('sam', 'routine.run', fire()), 'forbidden')
  const [a, b, again] = await Promise.all([
    routine(fire(), 'a'),
    routine(fire(), 'b'),
    routine(fire(), 'a'),
  ])
  assert.equal(a, again)
  assert.notEqual(a, b)
  const runs = await until(
    () => Promise.all([f.show(a), f.show(b)]),
    (items) => items.some((item) => field(item, 'state') === 'needs_review'),
  )
  const [first, later] = field(runs[0], 'state') === 'needs_review' ? [b, a] : [a, b]
  const complete = await f.wait(first, 'succeeded')
  assert.partialDeepStrictEqual(complete, {
    started_by: 'maya',
    routine: 'nightly',
    owner: 'service/automation',
    attempts: 1,
  })
  const review = await f.show(later)
  assert.partialDeepStrictEqual(review, {
    state: 'needs_review',
    reason: 'overlap',
    action: 'did_not_happen',
    attempts: 0,
    earlier: [{ run: first, owner: 'service/automation', input: request().input }],
  })
  await f.restart()
  assert.deepEqual(await f.show(later), review)
  assert.deepEqual(await f.inbox(), [])
  assert.deepEqual(await f.inbox('maya'), [])
  const diff = await routine(fire(2000))
  assert.partialDeepStrictEqual(await f.wait(diff, 'needs_review'), {
    attempts: 0,
    earlier: [{ run: first }],
  })
  await f.wait(await routine(fire(2000, 'another')), 'succeeded')
  assert.partialDeepStrictEqual(await f.get('maya', 'audit.list', { run: first }), [
    { actor: 'service/automation', operation: 'test.refund', outcome: 'sending' },
    { actor: 'person/maya', operation: 'routine.run', target: 'routine/nightly', outcome: 'ok' },
  ])
  assert.deepEqual(
    f.receiver.accepted.map((i) => i.body),
    [request().input, request(2000, 'another').input],
  )
})

test('ordinary publication cannot edit service grants or change the version a routine uses', async (t) => {
  const files = scheduled()
  const f = await fixture(true, files)
  t.after(f.close)
  await f.login('admin')
  const draft = await propose(
    f,
    { put: [{ ...files.automation, members: ['person/maya', 'service/automation'] }] },
    'maya',
  )
  refused(await sign(f, 'maya', 'change.publish', { change: draft }), 'forbidden')
  const changed = workspace().refund_order
  changed.input.properties.amount_cents.maximum = 1000
  const revision = await publish(f, { put: [changed] }, 'maya')
  assert.notEqual(revision, f.revision)
  refused(await f.call('maya', 'run.start', request()), 'invalid_input')
  await publish(f, { put: [{ ...files.support, members: ['person/maya'] }] })
  await f.restart()
  assert.deepEqual(await f.get('maya', 'routine.list'), [
    {
      routine: 'nightly',
      run_as: 'service/automation',
      function: 'refund_order',
      revision: f.revision,
      status: 'update_waiting',
    },
  ])
  const run = id(await f.get('maya', 'routine.run', fire()))
  await f.decide(await f.pending(run))
  assert.partialDeepStrictEqual(await f.wait(run, 'succeeded'), {
    revision: f.revision,
    owner: 'service/automation',
  })
  refused(await sign(f, 'maya', 'routine.authorize', { routine: 'nightly' }), 'forbidden')
  const signed = await sign(f, 'admin', 'routine.authorize', { routine: 'nightly' })
  assert.deepEqual(result(signed), { routine: 'nightly' })
  assert.match(signed.stderr, /service\/automation/)
  assert.match(signed.stderr, /"maximum":1000/)
  refused(await f.call('maya', 'routine.run', fire()), 'invalid_input')
  assert.partialDeepStrictEqual(await f.get('maya', 'routine.list'), [{ status: 'current' }])
  assert.equal(f.receiver.attempts.length, 1)
})

test('a required reviewer sees conditional service impact; only the actual publisher authorizes the revision', async (t) => {
  const review = {
    kind: 'policy',
    name: 'publishing',
    applies_to: ['change.publish'],
    on: ['workspace/current'],
    rule: { require_approval: 'group/finance' },
  }
  const f = await fixture(true, { ...scheduled(), publishing: review })
  t.after(f.close)
  await f.login('admin')
  const changed = workspace().refund_order
  changed.input.properties.amount_cents.maximum = 2000
  const change = await propose(f, { put: [changed] })
  const signed = await sign(f, 'sam', 'change.decide', {
    change,
    recipient: 'group/finance',
    choice: 'approve',
  })
  assert.deepEqual(result(signed), { change })
  assert.match(signed.stderr, /depends_on_publisher/)
  assert.match(signed.stderr, /service\/automation/)
  const activated = await sign(f, 'admin', 'change.publish', { change })
  assert.deepEqual(result(activated), { change })
  assert.match(activated.stderr, /"result":"authorize"/)
  assert.match(activated.stderr, /"account":"sandbox"/)
  const revision = await published(f, change)
  assert.partialDeepStrictEqual(await f.get('admin', 'audit.list'), [
    {
      operation: 'routine.update',
      actor: 'person/admin',
      target: 'routine/nightly',
      revision,
      outcome: 'authorize',
    },
  ])
  refused(await f.call('maya', 'routine.run', fire()), 'invalid_input')
  assert.equal(f.receiver.attempts.length, 0)
})

test('service access is live and cannot come from everyone or the triggering person', async (t) => {
  const files = scheduled()
  const all = { ...files.automation, name: 'everyone', members: [] }
  const f = await fixture(true, { ...files, all })
  t.after(f.close)
  await f.login('admin')
  const run = id(await f.get('maya', 'routine.run', fire()))
  await f.pending(run)
  await publish(f, { put: [{ ...files.automation, allows: [] }] })
  assert.partialDeepStrictEqual(await f.wait(run, 'failed'), { reason: 'forbidden', attempts: 0 })
  assert.partialDeepStrictEqual(await f.get('maya', 'routine.list'), [{ status: 'paused' }])
  refused(await f.call('maya', 'routine.run', fire()), 'blocked')
  refused(await f.call('admin', 'routine.run', fire()), 'blocked')
  assert.deepEqual(f.receiver.attempts, [])
})

test('an ordinary publisher cannot strand a pin by deleting the source or breaking its link', async (t) => {
  const f = await fixture(true, automatic())
  t.after(f.close)
  const linked = workspace().refund_order
  const step = linked.steps[0] ?? assert.fail()
  step.connection = 'missing'
  for (const [index, patch] of [
    { remove: ['function/refund_order'] },
    { put: [linked] },
  ].entries()) {
    await publish(f, patch, 'maya')
    await f.restart()
    assert.partialDeepStrictEqual(await f.get('maya', 'routine.list'), [
      { status: 'update_waiting', revision: f.revision },
    ])
    await f.wait(id(await f.get('maya', 'routine.run', fire(123, 'order' + index))), 'succeeded')
  }
  assert.equal(f.receiver.accepted.length, 2)
})

test('an overlap warns a reader without disclosing another function’s private input', async (t) => {
  const secret = 'internal_note'
  const files = automatic()
  const { refund_order: r } = workspace()
  const properties = {
    ...r.input.properties,
    note: { type: 'string', minLength: 1, maxLength: 80 },
  }
  const special = {
    ...r,
    name: 'private_refund',
    input: { ...r.input, properties, required: [...r.input.required, 'note'] },
  }
  const f = await fixture(true, { ...files, special })
  t.after(f.close)
  await f.login('admin')
  const run = id(
    await f.get('admin', 'run.start', {
      function: 'private_refund',
      input: { ...request().input, note: secret },
    }),
  )
  await f.wait(run, 'succeeded', 'admin')
  refused(await f.call('maya', 'run.show', { run }), 'forbidden')
  const next = id(await f.get('maya', 'routine.run', fire()))
  const shown = await f.wait(next, 'needs_review')
  assert.ok(!JSON.stringify(shown).includes(secret))
  assert.partialDeepStrictEqual(shown, { reason: 'overlap', withheld: 1 })
  assert.deepEqual(field(shown, 'earlier'), [])
  assert.partialDeepStrictEqual(await f.show(next, 'admin'), {
    earlier: [{ run, input: { note: secret } }],
  })
  const personal = id(await f.get('maya', 'run.start', request()))
  const item = await f.pending(personal, 'maya')
  assert.ok(!JSON.stringify(item).includes(secret))
  assert.equal(field(item, 'withheld'), 1)
  assert.deepEqual(field(item, 'earlier'), [])
  assert.deepEqual(field(item, 'settled_absent'), [])
  assert.equal(f.receiver.attempts.length, 1)
})

test('suspending the initiator leaves a separately authorized service running', async (t) => {
  const files = scheduled()
  files.finance.members.push('person/maya', 'service/automation')
  const f = await fixture(true, files)
  t.after(f.close)
  await f.login('admin')
  const run = id(await f.get('maya', 'routine.run', fire()))
  const item = await f.pending(run)
  assert.deepEqual(await f.inbox('maya'), [])
  assert.partialDeepStrictEqual(item, { owner: 'service/automation' })
  result(await sign(f, 'admin', 'person.suspend', { person: 'maya' }))
  await f.restart()
  await f.decide(item)
  await f.wait(run, 'succeeded', 'admin')
  assert.equal(f.receiver.accepted.length, 1)
})
