import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, id } from './support/flow.ts'
import { propose, publish, revision } from './support/changes.ts'
import { refused } from './support/headless.ts'
import { request, workspace } from './support/workspace.ts'

test('an unknown hold cannot be escaped by changing the type of its overlap field', async (t) => {
  const files = workspace()
  const original = files.refund_order
  const numeric = {
    ...original,
    input: {
      ...original.input,
      properties: {
        ...original.input.properties,
        order: { type: 'integer', minimum: 1, maximum: 100000 },
      },
    },
  }
  const f = await fixture(false, { ...files, refund_order: numeric })
  t.after(f.close)
  await f.login('admin')
  const run = id(
    await f.get('maya', 'run.start', {
      function: 'refund_order',
      input: { order: 1042, amount_cents: 5000 },
    }),
  )
  f.receiver.next('drop')
  await f.decide(await f.pending(run))
  await f.wait(run, 'needs_review')
  const proposeType = async () =>
    f.call('admin', 'change.propose', { base: await revision(f), put: [original] })
  refused(await proposeType(), 'blocked')
  refused(
    await f.call('admin', 'change.propose', {
      base: f.revision,
      put: [{ ...original, name: 'new_function' }],
    }),
    'invalid_input',
  )
  await publish(f, { remove: ['function/refund_order'] })
  await f.restart()
  refused(await proposeType(), 'blocked')
  refused(await f.call('maya', 'run.start', request()), 'forbidden')
  assert.equal(f.receiver.attempts.length, 1)
  assert.equal(f.receiver.accepted.length, 1)
})

test('draft authors do not inherit disclosure of existing permissions or keep revoked access', async (t) => {
  const files = workspace()
  const support = structuredClone(files.support)
  const may = ['change.propose']
  support.allows.push({ may, on: ['workspace/current'] })
  const f = await fixture(true, { ...files, support })
  t.after(f.close)
  await f.login('admin')
  const change = await propose(f, { remove: ['policy/review'] }, 'maya')
  refused(await f.call('maya', 'change.show', { change }), 'forbidden')
  may.push('change.read')
  await publish(f, { put: [support] })
  assert.partialDeepStrictEqual(await f.get('maya', 'change.show', { change }), {
    edits: [{ before: files.review }],
  })
  await publish(f, { put: [files.support] })
  refused(await f.call('maya', 'change.show', { change }), 'forbidden')
})

test('a hidden change cannot be disclosed through the publication proof prompt', async (t) => {
  const lock = {
    kind: 'policy',
    name: 'hide',
    applies_to: ['change.show'],
    on: ['workspace/current'],
    rule: { block: true },
  }
  const f = await fixture(true, { ...workspace(), lock })
  t.after(f.close)
  await f.login('admin')
  const change = await propose(f, { remove: ['policy/review'] })
  refused(await f.call('admin', 'change.show', { change }), 'blocked')
  const blocked = await f.call('admin', 'change.publish', { change })
  refused(blocked, 'blocked')
  assert.doesNotMatch(blocked.stderr, /require_approval|group\/finance/)
})

test('one hundred older draft reviews do not hide a run approval, and sections page independently', async (t) => {
  const files = workspace()
  const lock = {
    kind: 'policy',
    name: 'lock',
    applies_to: ['change.publish'],
    on: ['workspace/current'],
    rule: { require_approval: 'group/finance' },
  }
  const f = await fixture(true, { ...files, lock })
  t.after(f.close)
  await f.login('admin')
  const change = await propose(f, { remove: ['policy/review'] })
  await f.app.pool.query(
    `insert into proposal(id,base,proposer,edits,recipients)
    select gen_random_uuid(),base,proposer,edits,recipients from proposal,generate_series(1,100) where id=$1`,
    [change],
  )
  const run = id(await f.get('maya', 'run.start', request()))
  await f.wait(run, 'waiting')
  const first = await f.inbox()
  assert.equal(first.length, 100)
  assert.partialDeepStrictEqual(first[0], { request: { kind: 'approval', run } })
  const tail = await f.get('sam', 'inbox.list', { section: 'publications', offset: 100 })
  assert.ok(Array.isArray(tail))
  assert.equal(tail.length, 1)
  assert.partialDeepStrictEqual(tail[0], {
    request: { kind: 'publication', recipient: 'group/finance' },
  })
  assert.deepEqual(await f.get('sam', 'inbox.list', { section: 'decisions' }), [first[0]])
  assert.deepEqual(await f.inbox('maya'), [])
})
