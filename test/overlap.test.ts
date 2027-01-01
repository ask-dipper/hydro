import assert from 'node:assert/strict'
import { test } from 'node:test'
import { field, fixture, id, until } from './support/flow.ts'
import { refused } from './support/headless.ts'
import { request } from './support/workspace.ts'

type Fixture = Awaited<ReturnType<typeof fixture>>
type Requester = 'maya' | 'leo'

const start = async (f: Fixture, actor: Requester, cents: number, order?: string) =>
  id(await f.get(actor, 'run.start', request(cents, order)))
const prior = (run: string, owner: Requester, cents: number) => ({
  run,
  owner,
  input: request(cents).input,
})
const requestId = (item: unknown) => id(field(item, 'request'), 'id')
const count = (f: Fixture, order = '1042') =>
  f.receiver.accepted.filter(({ body }) => field(body, 'order') === order).length

/** Everything the run ever asked, oldest first. */
async function asked(f: Fixture, run: string, actor: Requester) {
  const decisions = field(await f.show(run, actor), 'decisions')
  assert.ok(Array.isArray(decisions))
  const list: unknown[] = decisions
  return list.map((d) => [field(d, 'kind'), field(d, 'state'), field(d, 'prior')])
}

/** Starts one refund each for Maya and Leo at once, then approves both at once. */
async function race(f: Fixture, mode: 'hold' | 'drop') {
  const [maya, leo] = await Promise.all([start(f, 'maya', 5000), start(f, 'leo', 5000)])
  const items = await Promise.all([f.pending(maya), f.pending(leo)])
  for (const item of items) assert.deepEqual(field(item, 'earlier'), [])
  f.receiver.next(mode)
  await Promise.all(items.map((item) => f.decide(item)))
  // Use the audit trail: the run may leave `held` again before we can look.
  const held = async (run: string) =>
    (await f.app.pool.query("select 1 from audit_event where run=$1 and outcome='held'", [run]))
      .rowCount
  const [mayaHeld] = await until(
    () => Promise.all([held(maya), held(leo)]),
    ([a, b]) => Boolean(a) || Boolean(b),
  )
  // `sending` is saved before the request leaves, so the shop may not have it yet.
  await until(
    async () => count(f),
    (n) => n === 1,
  )
  const sides = [
    { run: maya, actor: 'maya' as const, approval: items[0] },
    { run: leo, actor: 'leo' as const, approval: items[1] },
  ] as const
  return mayaHeld ? { sent: sides[1], held: sides[0] } : { sent: sides[0], held: sides[1] }
}

test('each later refund of an order waits for its requester, then an approver who sees every earlier one', async (t) => {
  const f = await fixture()
  t.after(f.close)
  await Promise.all([f.login('leo'), f.login('admin')])

  const first = await start(f, 'maya', 5000)
  const firstApproval = await f.pending(first)
  assert.deepEqual(field(firstApproval, 'earlier'), [])
  await f.decide(firstApproval)
  await f.wait(first, 'succeeded')

  // A caller cannot answer the question while asking for the refund.
  refused(await f.call('leo', 'run.start', { ...request(), confirmed: true }), 'invalid_input')
  const second = await start(f, 'leo', 5000)
  const question = await f.pending(second, 'leo')
  assert.partialDeepStrictEqual(question, {
    owner: 'leo',
    request: { kind: 'confirmation', recipient: 'person/leo', prior: [first] },
    intent: { input: request().input, account: 'sandbox' },
  })
  assert.deepEqual(field(question, 'earlier'), [prior(first, 'maya', 5000)])
  for (const other of ['maya', 'sam', 'admin'] as const) assert.deepEqual(await f.inbox(other), [])

  const yes = { id: requestId(question), choice: 'approve' }
  for (const other of ['maya', 'sam', 'admin'] as const)
    refused(
      await f.call(other, 'confirmation.decide', yes, undefined, f.users[other].password),
      'forbidden',
    )
  for (const actor of ['sam', 'leo'] as const)
    refused(
      await f.call(actor, 'approval.decide', yes, undefined, f.users[actor].password),
      'forbidden',
    )
  const unproven = await f.call('leo', 'confirmation.decide', yes, undefined, 'not-the-password')
  refused(unproven, 'presence_failed')
  // The terminal shows what was refunded before it accepts the password.
  const shown: unknown = JSON.parse(unproven.stderr.split('\n')[0] ?? '')
  assert.deepEqual(field(field(shown, 'summary'), 'earlier'), [prior(first, 'maya', 5000)])

  // The open question holds up neither another order nor its requester.
  const unrelated = await start(f, 'leo', 5000, '2000')
  const unrelatedApproval = await f.pending(unrelated)
  assert.deepEqual(field(unrelatedApproval, 'earlier'), [])
  await f.decide(unrelatedApproval)
  await f.wait(unrelated, 'succeeded', 'leo')
  assert.equal(count(f, '2000'), 1)
  assert.equal(count(f), 1)
  assert.deepEqual(await f.inbox('leo'), [question])

  await f.decide(question, 'leo')
  const approval = await f.pending(second)
  assert.partialDeepStrictEqual(approval, { request: { kind: 'approval', prior: [first] } })
  assert.deepEqual(field(approval, 'earlier'), [prior(first, 'maya', 5000)])
  refused(
    await f.call(
      'leo',
      'approval.decide',
      { id: requestId(approval), choice: 'approve' },
      undefined,
      f.users.leo.password,
    ),
    'forbidden',
  )
  assert.equal(count(f), 1)
  await f.decide(approval)
  await f.wait(second, 'succeeded', 'leo')
  assert.equal(count(f), 2)

  // A different amount is still the same order, even for someone who sent the last one.
  const third = await start(f, 'leo', 2000)
  const last = await f.pending(third, 'leo')
  assert.deepEqual(field(last, 'earlier'), [prior(first, 'maya', 5000), prior(second, 'leo', 5000)])
  assert.deepEqual(await f.inbox(), [])
  await f.decide(last, 'leo', 'reject')
  assert.partialDeepStrictEqual(await f.wait(third, 'failed', 'leo'), {
    reason: 'rejected',
    action: 'did_not_happen',
    attempts: 0,
  })
  assert.equal(count(f), 2)
  assert.equal(f.receiver.attempts.length, 3)
})

test('of two refunds approved at once, one is sent and the other asks again', async (t) => {
  const f = await fixture()
  t.after(f.close)
  await f.login('leo')
  const { sent, held } = await race(f, 'hold')
  assert.equal(count(f), 1)
  f.receiver.release()
  await f.wait(sent.run, 'succeeded', sent.actor)

  const question = await f.pending(held.run, held.actor)
  assert.partialDeepStrictEqual(question, { request: { kind: 'confirmation' } })
  assert.deepEqual(field(question, 'earlier'), [prior(sent.run, sent.actor, 5000)])
  assert.deepEqual(await f.inbox(), [])
  // Sam's yes was to a first refund. It cannot be used for a second.
  refused(
    await f.call(
      'sam',
      'approval.decide',
      { id: requestId(held.approval), choice: 'approve' },
      undefined,
      f.users.sam.password,
    ),
    'stale',
  )
  assert.equal(count(f), 1)

  await f.decide(question, held.actor)
  const approval = await f.pending(held.run)
  assert.deepEqual(field(approval, 'earlier'), [prior(sent.run, sent.actor, 5000)])
  assert.equal(count(f), 1)
  await f.decide(approval)
  await f.wait(held.run, 'succeeded', held.actor)
  assert.equal(count(f), 2)
  assert.deepEqual(await asked(f, held.run, held.actor), [
    ['approval', 'withdrawn', []],
    ['confirmation', 'approved', [sent.run]],
    ['approval', 'approved', [sent.run]],
  ])
})

test('an uncertain refund holds the same order across a restart, but not another order', async (t) => {
  const f = await fixture(false)
  t.after(f.close)
  await f.login('leo')
  const { sent, held } = await race(f, 'drop')
  await f.wait(sent.run, 'needs_review', sent.actor)
  await f.restart()

  const unrelated = await start(f, held.actor, 5000, '2000')
  await f.decide(await f.pending(unrelated))
  await f.wait(unrelated, 'succeeded', held.actor)
  assert.equal(count(f, '2000'), 1)

  assert.partialDeepStrictEqual(await f.show(sent.run, sent.actor), {
    state: 'needs_review',
    action: 'unknown',
  })
  assert.partialDeepStrictEqual(await f.show(held.run, held.actor), {
    state: 'waiting',
    reason: 'held',
    held_by: sent.run,
    action: 'ready',
    attempts: 0,
  })
  // A request made after the outcome became unknown is held too, before anyone is asked.
  const later = await start(f, held.actor, 2000)
  const heldRun = await f.wait(later, 'waiting', held.actor)
  assert.partialDeepStrictEqual(heldRun, {
    reason: 'held',
    held_by: sent.run,
    attempts: 0,
  })
  assert.deepEqual(field(heldRun, 'decisions'), [])
  // A previous approval does not release the hold. Only the original settlement is open.
  assert.deepEqual(await asked(f, held.run, held.actor), [['approval', 'approved', []]])
  const inbox = await f.inbox()
  assert.equal(inbox.length, 1)
  assert.partialDeepStrictEqual(inbox[0], {
    request: { kind: 'settlement', run: sent.run, state: 'unknown' },
  })
  assert.deepEqual(await f.inbox(held.actor), [])
  assert.equal(count(f), 1)
})

test('a newly completed refund invalidates answers that did not show it', async (t) => {
  const f = await fixture()
  t.after(f.close)
  await f.login('leo')
  const waiting = await start(f, 'leo', 5000)
  const uninformed = await f.pending(waiting)
  assert.deepEqual(field(uninformed, 'earlier'), [])

  const first = await start(f, 'maya', 5000)
  await f.decide(await f.pending(first))
  await f.wait(first, 'succeeded')
  await f.decide(uninformed)
  const question = await f.pending(waiting, 'leo')
  assert.deepEqual(field(question, 'earlier'), [prior(first, 'maya', 5000)])
  assert.equal(count(f), 1)
  await f.decide(question, 'leo')
  const outdated = await f.pending(waiting)
  assert.deepEqual(field(outdated, 'earlier'), [prior(first, 'maya', 5000)])

  // Now both Leo's confirmation and the open approval miss a second refund.
  const second = await start(f, 'maya', 2000)
  await f.decide(await f.pending(second, 'maya'), 'maya')
  await f.decide(await f.pending(second))
  await f.wait(second, 'succeeded')
  await f.decide(outdated)
  const both = [prior(first, 'maya', 5000), prior(second, 'maya', 2000)]
  const again = await f.pending(waiting, 'leo')
  assert.deepEqual(field(again, 'earlier'), both)
  assert.equal(count(f), 2)

  await f.decide(again, 'leo')
  const approval = await f.pending(waiting)
  assert.deepEqual(field(approval, 'earlier'), both)
  assert.equal(count(f), 2)
  await f.decide(approval)
  await f.wait(waiting, 'succeeded', 'leo')
  assert.equal(count(f), 3)
  const ids = [first, second].toSorted()
  assert.deepEqual(await asked(f, waiting, 'leo'), [
    ['approval', 'withdrawn', []],
    ['confirmation', 'withdrawn', [first]],
    ['approval', 'withdrawn', [first]],
    ['confirmation', 'approved', ids],
    ['approval', 'approved', ids],
  ])
})
