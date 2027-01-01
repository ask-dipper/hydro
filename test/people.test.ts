import assert from 'node:assert/strict'
import { test } from 'node:test'
import { field, fixture, id, until } from './support/flow.ts'
import { refused, result, success } from './support/headless.ts'
import { request, workspace } from './support/workspace.ts'

test('suspension removes live sessions and pending work; activation cannot revive either', async (t) => {
  const f = await fixture()
  t.after(f.close)
  await f.login('admin')
  const run = id(await f.get('maya', 'run.start', request()))
  const pending = await f.pending(run)
  const decision = { id: id(field(pending, 'request'), 'id'), choice: 'approve' }
  refused(
    await f.call('sam', 'person.suspend', { person: 'maya' }, undefined, f.users.sam.password),
    'forbidden',
  )
  refused(
    await f.call('admin', 'person.suspend', { person: 'maya' }, undefined, f.users.sam.password),
    'presence_failed',
  )
  const change = (op: string) =>
    f.call('admin', 'person.' + op, { person: 'maya' }, undefined, f.users.admin.password)
  const { app } = f
  success(
    await app.cli(
      'other',
      ['login', f.users.maya.email, '--password-stdin'],
      f.users.maya.password,
    ),
  )

  await app.pool.query(`create function missing_evidence() returns trigger language plpgsql as $$
    begin raise exception 'no evidence'; end $$;
    create trigger abort_suspension before insert on audit_event for each row
      when(new.operation='person.suspend' and new.outcome='ok') execute function missing_evidence()`)
  refused(await change('suspend'), 'unavailable')
  assert.deepEqual(await f.get('maya', 'whoami'), { person: 'maya' })
  assert.deepEqual(await f.inbox(), [pending])
  await app.pool.query('drop trigger abort_suspension on audit_event')

  assert.deepEqual(result(await change('suspend')), { person: 'maya' })
  refused(await f.call('maya', 'whoami'), 'sign_in')
  refused(await app.cli('other', ['whoami']), 'sign_in')
  refused(
    await app.cli(
      'third',
      ['login', f.users.maya.email, '--password-stdin'],
      f.users.maya.password,
    ),
    'sign_in',
  )
  assert.deepEqual(await f.inbox(), [])
  result(await change('activate'))
  refused(await f.call('maya', 'whoami'), 'sign_in')
  refused(await app.cli('other', ['whoami']), 'sign_in')
  await f.restart()
  // The terminal never overwrites an existing private session file.
  success(await app.cli('maya', ['logout']))
  await f.login('maya')
  refused(
    await f.call('sam', 'approval.decide', decision, undefined, f.users.sam.password),
    'forbidden',
  )
  assert.partialDeepStrictEqual(await f.wait(run, 'failed'), {
    action: 'did_not_happen',
    reason: 'forbidden',
    attempts: 0,
    decisions: [{ state: 'withdrawn' }],
  })
  assert.equal(f.receiver.attempts.length, 0)
})

test('a suspended person cannot trigger recovery sends even if quickly reactivated', async (t) => {
  const f = await fixture()
  t.after(f.close)
  await f.login('admin')
  const run = id(await f.get('maya', 'run.start', request()))
  f.receiver.next('hold')
  await f.decide(await f.pending(run))
  await until(
    async () => f.receiver.accepted.length,
    (n) => n === 1,
  )
  for (const op of ['suspend', 'activate']) {
    const reply = await f.call(
      'admin',
      'person.' + op,
      { person: 'maya' },
      undefined,
      f.users.admin.password,
    )
    assert.deepEqual(result(reply), { person: 'maya' })
  }
  assert.partialDeepStrictEqual(await f.show(run, 'admin'), { action: 'sending', attempts: 1 })
  await f.restart()
  const end = await f.wait(run, 'needs_review', 'admin')
  assert.partialDeepStrictEqual(end, { action: 'unknown', reason: 'forbidden', attempts: 1 })
  assert.partialDeepStrictEqual(await f.pending(run), { request: { kind: 'settlement' } })
  assert.equal(f.receiver.attempts.length, 1)
  assert.equal(f.receiver.accepted.length, 1)
})

test('the last administrator keeps access but can still invalidate every sign-in', async (t) => {
  const f = await fixture()
  t.after(f.close)
  await f.login('admin')
  const admin = { person: 'admin' }
  refused(
    await f.call('admin', 'person.suspend', admin, undefined, f.users.admin.password),
    'last_admin',
  )
  assert.deepEqual(
    result(await f.call('admin', 'person.revoke', admin, undefined, f.users.admin.password)),
    admin,
  )
  refused(await f.call('admin', 'whoami'), 'sign_in')
  success(await f.app.cli('admin', ['logout']))
  await f.login('admin')
  assert.deepEqual(await f.get('admin', 'whoami'), admin)
})

test('only one of the last two administrators can suspend the other', async (t) => {
  const files = workspace()
  files.admins.members.push('person/leo')
  const f = await fixture(true, files)
  t.after(f.close)
  await Promise.all([f.login('leo'), f.login('admin')])
  const replies = await Promise.all([
    f.call('leo', 'person.suspend', { person: 'admin' }, undefined, f.users.leo.password),
    f.call('admin', 'person.suspend', { person: 'leo' }, undefined, f.users.admin.password),
  ])
  assert.equal(replies.filter((r) => r.code === 0).length, 1)
  for (const reply of replies) if (reply.code !== 0) refused(reply, 'sign_in')
  const person = id(result(replies.find((r) => r.code === 0) ?? assert.fail()), 'person')
  assert.ok(person === 'leo' || person === 'admin')
  const other = person === 'leo' ? 'admin' : 'leo'
  await f.restart()
  refused(await f.call(person, 'whoami'), 'sign_in')
  assert.deepEqual(await f.get(other, 'whoami'), { person: other })
  refused(
    await f.call(other, 'person.suspend', { person: other }, undefined, f.users[other].password),
    'last_admin',
  )
})

test('a sign-in revoked while the operation waits for authority cannot release work', async (t) => {
  const f = await fixture()
  t.after(f.close)
  const { app } = f
  const barrier = await app.pool.connect()
  let answer
  try {
    await barrier.query('begin;select 1 from workspace for update')
    answer = f.call('maya', 'run.start', request())
    await until(
      async () =>
        (
          await app.pool.query(`select 1 from pg_stat_activity
      where wait_event_type='Lock' and query like '%from workspace for share%'`)
        ).rowCount,
      (n) => !!n,
    )
    success(await app.cli('maya', ['logout']))
    await barrier.query('commit')
  } finally {
    barrier.release(true)
  }
  refused(await answer, 'sign_in')
  assert.deepEqual(await f.inbox(), [])
  assert.equal((await app.pool.query('select * from run')).rowCount, 0)
  assert.equal(f.receiver.attempts.length, 0)
})
