import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { test } from 'node:test'
import { builds, dataWorkspace, dayRange } from './support/builds.ts'
import { publish, sign } from './support/changes.ts'
import { field, fixture, id, until } from './support/flow.ts'
import { refused, result } from './support/headless.ts'
import { order } from './support/shopify.ts'
import { request, workspace } from './support/workspace.ts'

/** Keeps the server's first send in flight, past its usual deadline, until `open`. */
async function firstSend() {
  let waiting: ServerResponse | undefined
  const server = createServer((_request, response) => {
    waiting = response
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address !== null && typeof address === 'object')
  const code = `const send = globalThis.fetch
    let first = true
    globalThis.fetch = async (input, options) => {
      if (!first || !String(input).includes('/actions/')) return send(input, options)
      first = false
      await send('http://127.0.0.1:${address.port}')
      return send(input, { ...options, signal: null })
    }`
  return {
    preload: 'data:text/javascript,' + encodeURIComponent(code),
    open: () => waiting?.end(),
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}

const decisions = (run: unknown) => {
  const list = field(run, 'decisions')
  assert.ok(Array.isArray(list))
  const items: unknown[] = list
  return items
}

/**
 * Sam approves a refund held behind another. Membership or policy changes, then reverts.
 * A held run never looks at its approvals, so only the activation itself can notice.
 */
async function rejoin(t: { after(done: () => unknown): void }, leaver: 'sam' | 'leo' | 'policy') {
  const files = workspace()
  const both = { ...files.finance, members: ['person/sam', 'person/leo'] }
  const gate = await firstSend()
  t.after(gate.close)
  const f = await fixture(true, { ...files, finance: both }, undefined, gate.preload)
  t.after(f.close)
  await f.login('admin')
  const start = async () => id(await f.get('maya', 'run.start', request()))
  const blocker = await start()
  const run = await start()
  const old = await f.pending(run)
  f.receiver.next('refuse')
  await f.decide(await f.pending(blocker))
  await until(
    () => f.show(blocker),
    (r) => field(r, 'action') === 'sending',
  )
  await f.decide(old)
  await until(
    () => f.show(run),
    (r) => field(r, 'held_by') === blocker,
  )
  const reroute = leaver === 'policy'
  const members = both.members.filter((m) => m !== 'person/' + leaver)
  const replacement = reroute
    ? { ...files.review, rule: { require_approval: 'group/admins' } }
    : { ...both, members }
  await publish(f, { put: [replacement] })
  const during = await f.show(run)
  await publish(f, { put: [reroute ? files.review : both] })
  assert.partialDeepStrictEqual(await f.show(run), { held_by: blocker, attempts: 0 })
  gate.open()
  assert.partialDeepStrictEqual(await f.wait(blocker, 'failed'), { action: 'did_not_happen' })
  await until(
    () => f.show(run),
    (r) => field(r, 'reason') !== 'held',
  )
  return { f, run, during, answer: { id: id(field(old, 'request'), 'id'), choice: 'approve' } }
}

test('an approver who leaves the group and rejoins must decide again, even if the run was held throughout', async (t) => {
  const { f, run, during, answer } = await rejoin(t, 'sam')
  // Withdrawn by the release that removed Sam, but who answered stays on the record.
  const withdrawn = { id: answer.id, state: 'withdrawn', responder: 'sam' }
  assert.partialDeepStrictEqual(await f.show(run), {
    state: 'waiting',
    reason: 'approval',
    attempts: 0,
  })
  assert.equal(f.receiver.accepted.length, 0)
  assert.partialDeepStrictEqual(during, { state: 'waiting', reason: 'held' })
  assert.partialDeepStrictEqual(decisions(during), [withdrawn])
  refused(await sign(f, 'sam', 'approval.decide', answer), 'stale')
  const audit = await f.get('admin', 'audit.list', { run })
  assert.ok(Array.isArray(audit))
  assert.ok(
    audit.some(
      (e: unknown) =>
        field(e, 'operation') === 'approval.decide' && field(e, 'actor') === 'person/sam',
    ),
  )

  await f.decide(await f.pending(run))
  const done = await f.wait(run, 'succeeded')
  assert.equal(decisions(done).length, 2)
  assert.partialDeepStrictEqual(decisions(done), [
    withdrawn,
    { state: 'approved', responder: 'sam' },
  ])
  assert.equal(f.receiver.accepted.length, 1)
})

test('restoring an approval rule cannot silently revive an answer while the run is held', async (t) => {
  const { f, run, during, answer } = await rejoin(t, 'policy')
  const state = await f.show(run)
  assert.equal(f.receiver.accepted.length, 0)
  assert.partialDeepStrictEqual(state, { state: 'waiting', reason: 'approval', attempts: 0 })
  assert.partialDeepStrictEqual(decisions(during), [
    { id: answer.id, state: 'withdrawn', recipient: 'group/finance', responder: 'sam' },
  ])
  refused(await sign(f, 'sam', 'approval.decide', answer), 'stale')
  const again = await f.pending(run)
  assert.notEqual(id(field(again, 'request'), 'id'), answer.id)
  await f.decide(again, 'sam', 'reject')
  await f.wait(run, 'failed')
  assert.equal(f.receiver.accepted.length, 0)
})

test('releases that keep the approver in the group leave the approval in place', async (t) => {
  const { f, run, during } = await rejoin(t, 'leo')
  assert.partialDeepStrictEqual(decisions(during), [{ state: 'approved', responder: 'sam' }])
  const done = await f.wait(run, 'succeeded')
  assert.equal(decisions(done).length, 1)
  assert.equal(f.receiver.accepted.length, 1)
})

test('an interrupted send is not retried on an approval whose approver left and rejoined', async (t) => {
  const files = workspace()
  const gate = await firstSend()
  t.after(gate.close)
  const f = await fixture(true, files, undefined, gate.preload)
  t.after(f.close)
  await f.login('admin')
  const run = id(await f.get('maya', 'run.start', request()))
  await f.decide(await f.pending(run))
  await until(
    () => f.show(run),
    (r) => field(r, 'action') === 'sending',
  )
  await publish(f, { put: [{ ...files.finance, members: [] }] })
  await publish(f, { put: [files.finance] })
  await f.restart()
  // The first send might have arrived, so a person settles it instead of anyone approving again.
  const end = await f.wait(run, 'needs_review')
  assert.partialDeepStrictEqual(end, { reason: 'decision_changed', attempts: 1 })
  assert.partialDeepStrictEqual(decisions(end), [{ state: 'withdrawn', responder: 'sam' }])
  assert.equal(f.receiver.attempts.length, 0)
})

test('removing a policy cannot make an expired request send before the worker checks its deadline', async (t) => {
  const f = await fixture()
  t.after(f.close)
  await f.login('admin')
  const run = id(await f.get('maya', 'run.start', request()))
  const old = await f.pending(run)
  // Simulate an elapsed deadline with the wake still queued.
  const expired = await f.app.pool.query(
    "update decision set expires_at=clock_timestamp()-interval '1 second' where id=$1 and state='pending'",
    [id(field(old, 'request'), 'id')],
  )
  assert.equal(expired.rowCount, 1)
  await publish(f, { remove: ['policy/review'] })
  const done = await until(
    () => f.show(run),
    (r) => !['waiting', 'running'].includes(id(r, 'state')),
  )
  assert.equal(f.receiver.attempts.length, 0)
  assert.partialDeepStrictEqual(done, {
    state: 'failed',
    reason: 'expired',
    decisions: [{ state: 'expired' }],
  })
})

test('losing and regaining the right to start does not release an interrupted delivery', async (t) => {
  const files = workspace()
  const gate = await firstSend()
  t.after(gate.close)
  const f = await fixture(true, files, undefined, gate.preload)
  t.after(f.close)
  await f.login('admin')
  const run = id(await f.get('maya', 'run.start', request()))
  const answer = { id: id(field(await f.pending(run), 'request'), 'id'), choice: 'approve' }
  const first = await sign(f, 'sam', 'approval.decide', answer, 'recorded')
  assert.deepEqual(result(first), { run })
  await until(
    () => f.show(run),
    (r) => field(r, 'action') === 'sending',
  )
  const lost = await publish(f, { put: [{ ...files.support, members: ['person/leo'] }] })
  refused(await f.call('maya', 'run.show', { run }), 'forbidden')
  await publish(f, { put: [files.support] })
  await f.app.stop(true)
  // Let a retry reach the receiver, if there is one.
  await f.app.start(f.accounts)
  const done = await until(
    () => f.show(run),
    (r) => field(r, 'state') !== 'running',
  )
  assert.equal(f.receiver.attempts.length, 0)
  assert.partialDeepStrictEqual(done, {
    state: 'needs_review',
    access_ended: lost,
    reason: 'forbidden',
    attempts: 1,
    action: 'unknown',
  })
  // Lost response: the original reviewer can retrieve the receipt. A
  // different request key cannot use that decision to release more work.
  const replay = await f.call('sam', 'approval.decide', answer, 'recorded')
  assert.deepEqual(result(replay), result(first))
  refused(await sign(f, 'sam', 'approval.decide', answer, 'different'), 'stale')
  assert.equal(f.receiver.attempts.length, 0)
  // Current access still authorizes new work on another order.
  const fresh = id(await f.get('maya', 'run.start', request(100, 'other-order')))
  await f.decide(await f.pending(fresh))
  await f.wait(fresh, 'succeeded')
  assert.deepEqual(
    f.receiver.accepted.map((a) => a.body),
    [request(100, 'other-order').input],
  )
})

test('a load cannot publish on an approval whose approver left and rejoined while it was reading', async (t) => {
  const files = dataWorkspace()
  const policy = {
    kind: 'policy',
    name: 'review_load',
    applies_to: ['dataset.build'],
    on: ['dataset/orders'],
    rule: { require_approval: 'group/finance' },
  }
  const f = await builds({ ...files, policy })
  t.after(f.close)
  await f.login('admin')
  const range = dayRange(1)
  f.shop.orders.push(order(1, range.start, '50'))
  const run = await f.start(range)
  const approval = await f.pending(run)
  f.shop.next('pass')
  f.shop.next('hold')
  await f.decide(approval)
  await until(
    async () => f.shop.attempts.length,
    (n) => n >= 2,
  )
  await publish(f, { put: [{ ...files.finance, members: [] }] })
  await publish(f, { put: [files.finance] })
  assert.partialDeepStrictEqual(await f.show(run), { state: 'running' })
  f.shop.release()
  const end = await f.wait(run, 'failed')
  assert.partialDeepStrictEqual(end, { reason: 'blocked', publication: null })
  assert.partialDeepStrictEqual(decisions(end), [{ state: 'withdrawn', responder: 'sam' }])
})
