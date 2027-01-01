import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { fixture, until } from './support/flow.ts'
import { publish } from './support/changes.ts'
import { refused, result, success } from './support/headless.ts'
import { shop } from './support/shop.ts'
import { request, workspace } from './support/workspace.ts'

const policy = (name: string, target: string, rule: object) => ({
  kind: 'policy',
  name,
  applies_to: ['connection.test'],
  on: ['connection/' + target],
  rule,
})
const link = (name: string, account: string) => ({
  kind: 'connection',
  name,
  connector: 'test',
  account,
})
const status = {
  method: 'GET',
  path: '/status',
  authorized: true,
  hasCredential: true,
  key: null,
  body: null,
}

// Two accounts at separate receivers. Only the first is granted to support.
async function connections(t: TestContext) {
  const base = workspace()
  const files = {
    ...base,
    support: {
      ...base.support,
      allows: [
        ...base.support.allows,
        { may: ['connection.test'], on: ['connection/shop', 'connection/unbound'] },
      ],
    },
    second: link('second', 'other'),
    unbound: link('unbound', 'missing'),
    blocked: link('blocked', 'sandbox'),
    reviewed: link('reviewed', 'sandbox'),
    stop: policy('stop', 'blocked', { block: true }),
    ask: policy('ask', 'reviewed', { require_approval: 'group/finance' }),
  }
  const f = await fixture(true, files)
  const other = await shop({ deduplicate: true })
  t.after(async () => {
    try {
      await f.close()
    } finally {
      await other.close()
    }
  })
  const accounts = {
    ...f.accounts,
    other: { origin: other.origin, token: other.token, rememberedSeconds: 3600 },
  }
  const restart = async () => {
    await f.app.stop()
    await f.app.start(accounts)
  }
  await restart()
  await f.login('admin')
  return {
    ...f,
    files,
    other,
    accounts,
    restart,
    check: (actor: 'maya' | 'sam' | 'admin', connection: string) =>
      f.call(actor, 'connection.test', { connection }),
  }
}

const shopIs = (ready: boolean) => ({ connection: 'connection/shop', account: 'sandbox', ready })

test('follow-up 17: a connection test makes one declared read and never follows a redirect', async (t) => {
  const f = await connections(t)
  const { receiver, other } = f
  const refresh = (op: string, limit = 'read') =>
    f.app.cli('maya', ['run', op, '--input', JSON.stringify(request()), '--effect-limit', limit])
  refused(await refresh('start'), 'effect_limit')
  refused(await refresh('start', 'write'), 'effect_limit')
  refused(await refresh('start', 'something_else'), 'invalid_input')
  assert.partialDeepStrictEqual(result(await refresh('preview')), {
    delivery: 'unknown',
    action: 'test.refund',
  })
  assert.equal(receiver.attempts.length, 0)
  assert.deepEqual(result(await f.check('maya', 'shop')), shopIs(true))
  assert.deepEqual(receiver.attempts, [status])

  for (const redirect of [
    other.origin + '/status',
    other.origin + '/actions/refund',
    receiver.origin + '/status',
    receiver.origin + '/actions/refund',
  ]) {
    receiver.attempts.length = 0
    receiver.next({ redirect })
    assert.deepEqual(result(await f.check('maya', 'shop')), shopIs(false), redirect)
    assert.deepEqual(receiver.attempts, [status], redirect)
  }
  for (const mode of ['fail', 'refuse', 'drop', 'hold', 'wrong', 'large'] as const) {
    receiver.attempts.length = 0
    receiver.next(mode)
    assert.deepEqual(result(await f.check('maya', 'shop')), shopIs(false), mode)
    assert.deepEqual(receiver.attempts, [status], mode)
  }
  receiver.release()
  assert.deepEqual(result(await f.check('maya', 'shop')), shopIs(true))

  assert.deepEqual(other.attempts, [])
  assert.deepEqual([...receiver.accepted, ...other.accepted], [])
  for (const table of ['run', 'action_record', 'outbox'])
    assert.equal((await f.app.pool.query('select 1 from ' + table)).rowCount, 0)
})

test('connection tests follow credential rotation and account rebinding without crossing accounts', async (t) => {
  const f = await connections(t)
  const { receiver, other, accounts } = f
  const old = receiver.token
  receiver.token = 'rotated_' + old
  const stale = await f.check('maya', 'shop')
  assert.deepEqual(result(stale), shopIs(false))
  receiver.next({ redirect: other.origin + '/status' })
  accounts.sandbox.token = receiver.token
  await f.restart()
  const redirected = await f.check('maya', 'shop')
  assert.deepEqual(result(redirected), shopIs(false))
  const fresh = await f.check('maya', 'shop')
  assert.deepEqual(result(fresh), shopIs(true))
  assert.deepEqual(receiver.attempts, [{ ...status, authorized: false }, status, status])
  assert.deepEqual(other.attempts, [])

  receiver.attempts.length = 0
  await publish(f, { put: [link('shop', 'other')] })
  const rebound = await f.check('maya', 'shop')
  assert.deepEqual(result(rebound), { ...shopIs(true), account: 'other' })
  assert.deepEqual(receiver.attempts, [])
  assert.deepEqual(other.attempts, [status])
  assert.deepEqual([...receiver.accepted, ...other.accepted], [])

  const { rows } = await f.app.pool.query('select * from audit_event')
  const replies = [stale, redirected, fresh, rebound].map((r) => r.stdout + r.stderr)
  const visible = f.app.logs + JSON.stringify(rows) + replies.join('')
  for (const secret of [old, receiver.token, other.token, receiver.origin, other.origin])
    assert.ok(!visible.includes(secret))
})

test('an outside read releases database locks and rechecks the session and grant before disclosure', async (t) => {
  const f = await connections(t)
  const { app, receiver } = f
  receiver.next('hold')
  const pending = f.check('maya', 'shop')
  await until(
    async () => receiver.attempts.length,
    (n) => n === 1,
  )
  success(await app.cli('maya', ['logout']))
  receiver.release()
  refused(await pending, 'sign_in')
  await f.login('maya')
  receiver.next('hold')
  const second = f.check('maya', 'shop')
  await until(
    async () => receiver.attempts.length,
    (n) => n === 2,
  )
  // An administrator can revoke the caller even while the receiver is stalled.
  const lock = await app.pool.connect()
  try {
    await lock.query('begin')
    await lock.query('select 1 from workspace for update nowait')
    await lock.query('update workspace set definitions=$1,revision=$2', [
      JSON.stringify(Object.values({ ...f.files, support: workspace().support })),
      'b'.repeat(40),
    ])
    await lock.query('commit')
  } finally {
    lock.release(true)
    receiver.release()
  }
  refused(await second, 'forbidden')
  assert.deepEqual(
    (
      await app.pool.query(`select outcome from audit_event
    where operation='connection.test' order by id`)
    ).rows,
    ['reading', 'sign_in', 'reading', 'forbidden'].map((outcome) => ({ outcome })),
  )
})

test('a broken dispatch audit stops the connection test before it can release a credential', async (t) => {
  const f = await connections(t)
  await f.app.pool.query(`create function deny_reads() returns trigger language plpgsql as
      $$ begin raise exception 'no evidence';end $$;
      create trigger deny_reads before insert on audit_event
      for each row when (new.outcome='reading') execute function deny_reads()`)
  refused(await f.check('maya', 'shop'), 'unavailable')
  assert.deepEqual(f.receiver.attempts, [])
})

test('denied, blocked and malformed connection tests send nothing', async (t) => {
  const f = await connections(t)
  refused(await f.check('sam', 'shop'), 'forbidden')
  // Permission is per connection, and a hidden one looks the same as a missing one.
  refused(await f.check('maya', 'second'), 'forbidden')
  refused(await f.check('maya', 'absent'), 'forbidden')
  refused(await f.check('admin', 'absent'), 'forbidden')
  // Policies also bind administrators. An approval rule cannot be skipped.
  refused(await f.check('admin', 'blocked'), 'blocked')
  refused(await f.check('admin', 'reviewed'), 'blocked')
  refused(await f.check('maya', 'unbound'), 'blocked')
  for (const input of [
    {},
    { connection: 'connection/shop' },
    { connection: '../actions/refund' },
    { connection: 'shop', url: f.other.origin },
    { connection: 'shop', method: 'POST', path: '/actions/refund' },
  ])
    refused(await f.call('maya', 'connection.test', input), 'invalid_input')

  await publish(f, { put: [workspace().support] })
  refused(await f.check('maya', 'shop'), 'forbidden')
  assert.deepEqual([...f.receiver.attempts, ...f.other.attempts], [])

  const { rows } = await f.app.pool.query(
    `select actor,target,outcome,count(*)::int from audit_event
    where operation='connection.test' group by 1,2,3 order by 1,2,3`,
  )
  assert.deepEqual(rows, [
    { actor: 'person/admin', target: null, outcome: 'blocked', count: 2 },
    { actor: 'person/admin', target: null, outcome: 'forbidden', count: 1 },
    { actor: 'person/maya', target: null, outcome: 'blocked', count: 1 },
    { actor: 'person/maya', target: null, outcome: 'forbidden', count: 3 },
    { actor: 'person/maya', target: null, outcome: 'invalid_input', count: 5 },
    { actor: 'person/sam', target: null, outcome: 'forbidden', count: 1 },
  ])
})
