import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { propose, published, revision, sign } from './support/changes.ts'
import { field, fixture, id, until } from './support/flow.ts'
import { refused, result } from './support/headless.ts'
import { workspace } from './support/workspace.ts'

const root = 'workspace/current'
const editors = () => {
  const w = workspace()
  w.support.allows.push({ may: ['change.propose', 'change.publish', 'change.read'], on: [root] })
  return w
}
const ordinary = { ...workspace().refund_order, name: 'another_function' }

test('follow-up 14: an ordinary publisher cannot gain access by editing, deleting or mixing definitions', async (t) => {
  const files = editors()
  const f = await fixture(true, files)
  t.after(f.close)
  await f.login('admin')
  const elevate = { ...files.finance, members: ['person/sam', 'person/maya'] }
  for (const patch of [
    { put: [elevate] },
    { remove: ['policy/review'] },
    { put: [{ ...files.admins, members: ['person/maya'] }, ordinary] },
    { put: [{ ...files.shop, account: 'alternate' }] },
    { put: [ordinary], remove: ['group/admins'] },
  ]) {
    const change = await propose(f, patch, 'maya')
    const view = await f.get('maya', 'change.show', { change })
    assert.equal(field(view, 'authority'), true)
    refused(await sign(f, 'maya', 'change.publish', { change }), 'forbidden')
    refused(await f.call('sam', 'change.show', { change }), 'forbidden')
    assert.equal(await revision(f), f.revision)
  }
  refused(
    await f.call('maya', 'change.propose', {
      base: f.revision,
      put: [{ ...files.refund, overlap: ['amount_cents'] }],
    }),
    'blocked',
  )
  refused(
    await f.call('maya', 'change.propose', { base: f.revision, put: [elevate, elevate] }),
    'invalid_input',
  )
  refused(
    await f.call('maya', 'change.propose', {
      base: f.revision,
      put: [{ ...ordinary, admin: true }],
    }),
    'invalid_input',
  )
  const last = await propose(f, { remove: ['group/admins'] })
  refused(await sign(f, 'admin', 'change.publish', { change: last }), 'last_admin')

  const change = await propose(f, { put: [ordinary] }, 'maya')
  const queued = await sign(f, 'maya', 'change.publish', { change }, 'publish1')
  assert.deepEqual(result(queued), { change })
  const next = await published(f, change, 'maya')
  assert.notEqual(next, f.revision)
  await f.restart()
  assert.equal(await revision(f), next)
  assert.deepEqual(await f.get('maya', 'change.publish', { change }, 'publish1'), { change })
  const history = await f.get('admin', 'audit.list')
  assert.ok(Array.isArray(history))
  assert.partialDeepStrictEqual(history, [
    {
      actor: 'person/maya',
      operation: 'change.activate',
      target: 'change/' + change,
      revision: f.revision,
      outcome: 'published',
    },
  ])
  assert.equal(f.receiver.attempts.length, 0)
})

test('a publishing policy cannot remove itself without the independent approval it already requires', async (t) => {
  const files = workspace()
  const lock = {
    kind: 'policy',
    name: 'lock',
    on: ['policy/lock'],
    applies_to: ['change.publish'],
    rule: { require_approval: 'group/finance' },
  }
  const f = await fixture(true, { ...files, lock })
  t.after(f.close)
  await f.login('admin')
  const change = await propose(f, { remove: ['policy/lock'] })
  refused(await sign(f, 'admin', 'change.publish', { change }), 'approval_required')
  assert.equal(await revision(f), f.revision)
  const vote = { change, recipient: 'group/finance', choice: 'approve' }
  refused(await sign(f, 'admin', 'change.decide', vote), 'forbidden')
  refused(await sign(f, 'maya', 'change.decide', vote), 'forbidden')
  await f.restart()
  assert.partialDeepStrictEqual(await f.inbox(), [
    {
      request: { kind: 'publication', id: change, recipient: 'group/finance' },
      targets: ['policy/lock'],
    },
  ])
  const declined = await sign(f, 'sam', 'change.decide', { ...vote, choice: 'reject' })
  result(declined)
  refused(await sign(f, 'admin', 'change.publish', { change }), 'stale')
  const approved = await propose(f, { remove: ['policy/lock'] })
  const reply = await sign(f, 'sam', 'change.decide', { ...vote, change: approved })
  assert.match(reply.stderr, /require_approval/)
  assert.match(reply.stderr, /"after":null/)
  assert.deepEqual(result(reply), { change: approved })
  assert.deepEqual(await f.inbox(), [])
  result(await sign(f, 'admin', 'change.publish', { change: approved }))
  const next = await published(f, approved)
  assert.notEqual(next, f.revision)
  assert.partialDeepStrictEqual(await f.get('admin', 'change.show', { change: approved }), {
    answers: [{ responder: 'sam', choice: 'approve' }],
  })
})

test('two administrators cannot use reviewed drafts to remove each other twice', async (t) => {
  const files = workspace()
  files.admins.members.push('person/leo')
  const f = await fixture(true, files)
  t.after(f.close)
  await Promise.all([f.login('admin'), f.login('leo')])
  const actors = ['admin', 'leo'] as const
  const drafts = await Promise.all(
    actors.map(async (actor) => {
      const change = await propose(
        f,
        { put: [{ ...files.admins, members: ['person/' + actor] }] },
        actor,
      )
      const reviewed = await f.get(actor, 'change.show', { change })
      assert.partialDeepStrictEqual(reviewed, { base: f.revision, state: 'draft', authority: true })
      return { actor, change }
    }),
  )
  const replies = await Promise.all(
    drafts.map(({ actor, change }) => sign(f, actor, 'change.publish', { change })),
  )
  for (const reply of replies) if (reply.code !== 0) refused(reply, 'forbidden')
  await until(
    () => revision(f),
    (r) => r !== f.revision,
  )
  const authorized = (await f.call('admin', 'audit.list')).code === 0 ? 'admin' : 'leo'
  const views = await until(
    () => Promise.all(drafts.map(({ change }) => f.get(authorized, 'change.show', { change }))),
    (list) => list.every((r) => ['published', 'stale'].includes(id(r, 'state'))),
  )
  assert.deepEqual(views.map((r) => field(r, 'state')).sort(), ['published', 'stale'])
  const winner = drafts[views.findIndex((r) => field(r, 'state') === 'published')]
  const other = drafts.find((d) => d.actor !== winner?.actor)
  assert.ok(winner && other)
  assert.equal(winner.actor, authorized)
  refused(await f.call(other.actor, 'change.show', { change: other.change }), 'forbidden')
  refused(await sign(f, other.actor, 'change.publish', { change: other.change }), 'forbidden')
  const again = await propose(
    f,
    { put: [{ ...files.admins, members: files.admins.members }] },
    winner.actor,
  )
  result(await sign(f, winner.actor, 'change.publish', { change: again }))
  await published(f, again, winner.actor)
  refused(await sign(f, other.actor, 'change.publish', { change: other.change }), 'stale')
})

test('a crash after Git but before activation leaves old access until the audited commit', async (t) => {
  const f = await fixture()
  t.after(f.close)
  await f.login('admin')
  const { app } = f
  const files = workspace()
  const change = await propose(f, {
    put: [{ ...files.admins, members: ['person/admin', 'person/maya'] }],
  })
  await app.pool.query(`create function miss_event() returns trigger language plpgsql as $$
    begin raise exception 'no audit';end $$;
    create trigger miss_event before insert on audit_event for each row
    when(new.operation='change.activate') execute function miss_event()`)
  result(await sign(f, 'admin', 'change.publish', { change }, 'deploy'))
  await until(
    async () => app.logs,
    (logs) => logs.includes('"operation":"change.activate","outcome":"retry"'),
  )
  assert.equal(await revision(f), f.revision)
  refused(await f.call('maya', 'audit.list'), 'forbidden')
  const refs = async () =>
    (
      await promisify(execFile)(
        'git',
        ['for-each-ref', '--format=%(objectname)', 'refs/dipper/versions'],
        { cwd: app.repo },
      )
    ).stdout
      .trim()
      .split('\n')
  const before = await refs()
  assert.equal(before.length, 2)
  const next = before.find((r) => r !== f.revision)
  await app.stop(true)
  await app.pool.query('drop trigger miss_event on audit_event')
  await app.start(f.accounts)
  assert.equal(await published(f, change), next)
  assert.deepEqual(await refs(), before)
  const events = await f.get('maya', 'audit.list')
  assert.ok(Array.isArray(events))
  const audit: unknown[] = events
  assert.equal(audit.filter((e) => field(e, 'operation') === 'change.activate').length, 1)
  assert.deepEqual(await f.get('admin', 'change.publish', { change }, 'deploy'), { change })
})
