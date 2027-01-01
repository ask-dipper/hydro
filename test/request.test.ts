import assert from 'node:assert/strict'
import { test } from 'node:test'
import { field, fixture, id } from './support/flow.ts'
import { refused, result } from './support/headless.ts'
import { request } from './support/workspace.ts'

test('signed-in people request, restart, inspect, decide and verify one effect at the receiver', async (t) => {
  const f = await fixture()
  t.after(f.close)
  const { app, receiver, users } = f
  refused(await f.call('sam', 'run.start', request()), 'forbidden')
  refused(await f.call('maya', 'run.start', request(-1)), 'invalid_input')
  assert.equal((await app.pool.query('select 1 from run')).rowCount, 0)
  assert.equal((await app.pool.query('select 1 from outbox')).rowCount, 0)
  assert.equal(receiver.attempts.length, 0)

  const attempts = await Promise.all(
    Array.from({ length: 8 }, () => f.get('maya', 'run.start', request(), 'ticket')),
  )
  const run = id(attempts[0])
  for (const reply of attempts) assert.deepEqual(reply, { run })
  refused(await f.call('maya', 'run.start', request(6000), 'ticket'), 'conflict')
  const item = await f.pending(run)
  assert.partialDeepStrictEqual(item, {
    owner: 'maya',
    request: { kind: 'approval', state: 'pending', recipient: 'group/finance' },
    intent: { input: request().input, account: 'sandbox', action: 'test.refund' },
  })
  assert.deepEqual(await f.inbox('maya'), [])
  const decision = { id: id(field(item, 'request'), 'id'), choice: 'approve' }
  refused(
    await f.call('maya', 'approval.decide', decision, undefined, users.maya.password),
    'forbidden',
  )
  refused(await f.call('sam', 'approval.decide', { ...decision, amount: 20 }), 'invalid_input')
  refused(
    await f.call('sam', 'approval.decide', decision, undefined, users.maya.password),
    'presence_failed',
  )
  const cached = await f.call('sam', 'approval.decide', decision)
  assert.equal(cached.code, 1)
  assert.match(cached.stderr, /amount_cents/)
  assert.match(cached.stderr, /sandbox/)
  assert.equal(receiver.attempts.length, 0)
  assert.partialDeepStrictEqual(await f.show(run), {
    state: 'waiting',
    attempts: 0,
    revision: f.revision,
  })

  await f.restart()
  assert.deepEqual(await f.inbox(), [item])
  const replies = await Promise.all(
    [1, 2].map(() => f.call('sam', 'approval.decide', decision, undefined, users.sam.password)),
  )
  const winners = replies.filter((reply) => reply.code === 0)
  assert.equal(winners.length, 1)
  for (const winner of winners) assert.deepEqual(result(winner), { run })
  const done = await f.wait(run, 'succeeded')
  assert.equal(receiver.accepted.length, 1)
  assert.equal(receiver.attempts.length, 1)
  assert.deepEqual(receiver.accepted[0]?.body, request().input)
  assert.partialDeepStrictEqual(done, {
    action: 'happened',
    attempts: 1,
    outside_id: receiver.accepted[0]?.id,
    decisions: [{ id: decision.id, responder: 'sam', state: 'approved' }],
  })
  assert.deepEqual(await f.get('maya', 'run.start', request(), 'ticket'), { run })
  assert.deepEqual(await f.inbox(), [])
  assert.equal((await app.pool.query('select 1 from run')).rowCount, 1)
  assert.equal((await app.pool.query('select 1 from decision')).rowCount, 1)
  for (const secret of [users.maya.password, users.sam.password, receiver.token, 'amount_cents'])
    assert.ok(!app.logs.includes(secret))
})

test('a rejection, a stale response and a failed audit never become sends', async (t) => {
  const f = await fixture()
  t.after(f.close)
  const { app, receiver } = f
  const run = id(await f.get('maya', 'run.start', request()))
  const item = await f.pending(run)
  const answer = { id: id(field(item, 'request'), 'id'), choice: 'approve' }
  await app.pool.query(`create function deny_evidence() returns trigger language plpgsql as
    $$ begin raise exception 'no audit';end $$;
    create trigger break_audit before insert on audit_event
    for each row when (new.operation='approval.decide' and new.outcome='ok') execute function deny_evidence()`)
  refused(
    await f.call('sam', 'approval.decide', answer, undefined, f.users.sam.password),
    'unavailable',
  )
  assert.deepEqual(await f.inbox(), [item])
  await app.pool.query('drop trigger break_audit on audit_event')
  await f.decide(item, 'sam', 'reject')
  assert.partialDeepStrictEqual(await f.wait(run, 'failed'), {
    reason: 'rejected',
    action: 'did_not_happen',
  })
  refused(await f.call('sam', 'approval.decide', answer, undefined, f.users.sam.password), 'stale')
  await f.restart()
  assert.equal((await f.inbox()).length, 0)
  assert.equal(receiver.attempts.length, 0)
})
