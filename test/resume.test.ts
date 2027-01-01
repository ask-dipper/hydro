import assert from 'node:assert/strict'
import { test } from 'node:test'
import { publish } from './support/changes.ts'
import { field, fixture, id } from './support/flow.ts'
import { refused } from './support/headless.ts'
import { shop } from './support/shop.ts'
import { request, workspace } from './support/workspace.ts'

async function waiting(f: Awaited<ReturnType<typeof fixture>>) {
  await f.login('admin')
  const run = id(await f.get('maya', 'run.start', request(18000), 'pending'))
  const old = await f.pending(run)
  const answer = { id: id(field(old, 'request'), 'id'), choice: 'approve' }
  return { run, old, answer }
}

const files = workspace()
const cases = [
  {
    mode: 'requester loses access',
    reason: 'forbidden',
    patch: { put: [{ ...files.support, members: ['person/leo'] }] },
  },
  { mode: 'connection removed', reason: 'blocked', patch: { remove: ['connection/shop'] } },
  {
    mode: 'connection points elsewhere',
    reason: 'blocked',
    patch: { put: [{ ...files.shop, account: 'other' }] },
  },
]

for (const { mode, reason, patch } of cases) {
  test(
    'core 3: ' + mode + ' stops the waiting request without sending to either store',
    async (t) => {
      const f = await fixture()
      t.after(f.close)
      const other = await shop({ deduplicate: true })
      t.after(other.close)
      const accounts = {
        ...f.accounts,
        other: { origin: other.origin, token: other.token, rememberedSeconds: 3600 },
      }
      await f.app.stop()
      await f.app.start(accounts)
      const { run, answer } = await waiting(f)
      const version = await publish(f, patch)
      await f.app.stop(true)
      await f.app.start(accounts)
      assert.partialDeepStrictEqual(await f.wait(run, 'failed', 'admin'), {
        reason,
        attempts: 0,
        action: 'did_not_happen',
        revision: f.revision,
        decisions: [{ state: 'withdrawn' }],
      })
      assert.deepEqual(await f.inbox(), [])
      refused(
        await f.call('sam', 'approval.decide', answer, undefined, f.users.sam.password),
        'stale',
      )
      if (reason === 'forbidden') {
        refused(await f.call('maya', 'run.show', { run }), 'forbidden')
        refused(await f.call('maya', 'run.start', request(18000), 'pending'), 'forbidden')
      } else refused(await f.call('maya', 'run.rerun', { run }), 'blocked')
      assert.partialDeepStrictEqual(await f.get('admin', 'audit.list', { run }), [
        { actor: 'person/maya', operation: 'test.refund', revision: version, outcome: reason },
      ])
      assert.deepEqual([...f.receiver.attempts, ...other.attempts], [])
      assert.deepEqual([...f.receiver.accepted, ...other.accepted], [])
    },
  )
}

test('core 3: publishing a new approval rule reroutes the old run, not the answer', async (t) => {
  const f = await fixture()
  t.after(f.close)
  const { run, answer } = await waiting(f)
  const next = await publish(f, {
    put: [{ ...files.review, rule: { require_approval: 'group/admins' } }],
  })
  await f.restart()
  const item = await f.pending(run, 'admin')
  assert.deepEqual(await f.inbox(), [])
  refused(
    await f.call('sam', 'approval.decide', answer, undefined, f.users.sam.password),
    'forbidden',
  )
  assert.notEqual(field(field(item, 'request'), 'id'), answer.id)
  assert.equal(f.receiver.attempts.length, 0)
  await f.decide(item, 'admin')
  assert.partialDeepStrictEqual(await f.wait(run, 'succeeded'), {
    revision: f.revision,
    decisions: [
      { state: 'withdrawn', recipient: 'group/finance' },
      { state: 'approved', responder: 'admin' },
    ],
  })
  assert.partialDeepStrictEqual(await f.get('maya', 'audit.list', { run }), [
    { actor: 'person/admin', operation: 'approval.decide', revision: next, outcome: 'ok' },
  ])
  assert.equal(f.receiver.accepted.length, 1)
  assert.deepEqual(f.receiver.accepted[0]?.body, request(18000).input)
})

test('core 3: an unrelated edit preserves the decision and the exact old function still runs', async (t) => {
  const f = await fixture()
  t.after(f.close)
  const { run, old } = await waiting(f)
  const copy = workspace().refund_order
  copy.input.properties.amount_cents.maximum = 1000
  await publish(f, { put: [{ ...copy, name: 'new_function' }] })
  await f.restart()
  assert.deepEqual(await f.inbox(), [old])
  // Even changing the original function's contract applies only to future starts.
  const next = await publish(f, { put: [copy] })
  refused(await f.call('maya', 'run.start', request(18000)), 'invalid_input')
  assert.deepEqual(await f.inbox(), [old])
  await f.decide(old)
  assert.partialDeepStrictEqual(await f.wait(run, 'succeeded'), {
    revision: f.revision,
    attempts: 1,
  })
  assert.partialDeepStrictEqual(await f.get('maya', 'audit.list', { run }), [
    { revision: next, operation: 'test.refund', outcome: 'sending' },
  ])
  assert.equal(f.receiver.accepted.length, 1)
  assert.deepEqual(f.receiver.accepted[0]?.body, request(18000).input)
})
