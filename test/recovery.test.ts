import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, id } from './support/flow.ts'
import { headless, refused, success } from './support/headless.ts'
import { person, request, workspace } from './support/workspace.ts'

test('installation requires a provisioned administrator before enrolling anyone', async (t) => {
  const app = await headless()
  t.after(() => app.close())
  await assert.rejects(app.install(workspace(), [person('maya')]), /Unable to start/)
  assert.equal((await app.pool.query('select * from workspace')).rowCount, 0)
  assert.equal((await app.pool.query('select * from person')).rowCount, 0)
  assert.equal((await app.pool.query('select * from identity."user"')).rowCount, 0)
})

test('a partial install requires the original credential and binds exactly that identity', async (t) => {
  const app = await headless()
  t.after(() => app.close())
  const admin = person('admin')
  const maya = person('maya')
  // This email passes the host form but not the credential service, after
  // creating the first account. Neither person has a workspace binding yet.
  await assert.rejects(
    app.install(workspace(), [admin, { ...maya, email: 'not-an-email' }]),
    /Unable to start/,
  )
  const identity = await app.pool.query('select id from identity."user" where email=$1', [
    admin.email,
  ])
  assert.equal(identity.rowCount, 1)
  const retry = (password: string) => app.resumeInstall([{ ...admin, password }, maya])
  const wrong = await retry(person('admin').password)
  assert.equal(wrong.code, 1)
  assert.match(wrong.stderr, /Unable to start/)
  for (const table of ['person', 'workspace', 'identity.session'])
    assert.equal((await app.pool.query('select 1 from ' + table)).rowCount, 0)
  assert.equal((await app.pool.query('select 1 from identity."user"')).rowCount, 1)
  assert.partialDeepStrictEqual(success(await retry(admin.password)), { people: 2 })
  assert.deepEqual(
    (await app.pool.query("select identity_id as id from person where name='admin'")).rows,
    identity.rows,
  )
  assert.equal((await app.pool.query('select 1 from identity.session')).rowCount, 0)
  await app.start()
  success(await app.cli('admin', ['login', admin.email, '--password-stdin'], admin.password))
})

test('first installs once, with no listener after a failed or repeated setup', async (t) => {
  const app = await headless()
  t.after(() => app.close())
  const revision = await app.prepare(workspace())
  const admin = person('admin')
  const other = person('maya')
  const bad = await app.first([other])
  assert.equal(bad.code, 1)
  assert.equal(bad.stdout, '')
  assert.equal((await app.pool.query('select 1 from workspace')).rowCount, 0)
  assert.equal((await app.pool.query('select 1 from identity."user"')).rowCount, 0)
  assert.equal((await app.host('first', 'extra')).code, 2)
  // Leave one credential behind. A first start must not bind a different password.
  const partial = await app.first([admin, { ...other, email: 'not-an-email' }])
  assert.equal(partial.code, 1)
  const original = await app.pool.query('select id from identity."user"')
  assert.equal(original.rowCount, 1)
  const wrong = person('admin')
  const retry = await app.first([wrong])
  assert.equal(retry.code, 1)
  assert.equal(retry.stdout, '')
  assert.equal((await app.pool.query('select 1 from workspace')).rowCount, 0)
  await app.start({}, undefined, undefined, { revision, people: [admin] })
  assert.deepEqual(
    (await app.pool.query("select identity_id as id from person where name='admin'")).rows,
    original.rows,
  )
  assert.equal(await app.pinned(revision), revision)
  success(await app.cli('admin', ['login', admin.email, '--password-stdin'], admin.password))
  const during = await app.first([admin, other])
  assert.equal(during.code, 1)
  assert.doesNotMatch(during.stderr, /Already installed/)
  await app.stop(true)
  const repeat = await app.first([wrong, other])
  assert.equal(repeat.code, 1)
  assert.equal(repeat.stdout, '')
  assert.match(repeat.stderr, /Already installed/)
  assert.equal((await app.pool.query('select 1 from identity."user"')).rowCount, 1)
  assert.equal(
    (await app.pool.query("select 1 from audit_event where operation='workspace.install'"))
      .rowCount,
    1,
  )
  await app.start()
  assert.partialDeepStrictEqual(success(await app.cli('admin', ['whoami'])), {
    result: { person: 'admin' },
  })
  refused(
    await app.cli('wrong', ['login', admin.email, '--password-stdin'], wrong.password),
    'sign_in',
  )
  success(await app.cli('again', ['login', admin.email, '--password-stdin'], admin.password))
  for (const account of [admin, wrong, other])
    for (const value of [account.email, account.password]) {
      assert.ok(!(app.logs + JSON.stringify([bad, partial, retry, during, repeat])).includes(value))
    }
})

test('the offline host alone can replace the last administrator and both prior sessions end', async (t) => {
  const f = await fixture()
  t.after(f.close)
  const { app } = f
  await f.login('admin')
  const who = { previous: 'admin', replacement: 'leo' }
  await f.login('leo')
  refused(await f.call('admin', 'person.recover', who), 'unknown_operation')
  assert.equal((await app.host('recover', 'admin', 'leo')).code, 1)
  const run = id(await f.get('admin', 'run.start', request()))
  await f.pending(run)
  await app.stop()
  assert.equal((await app.host('recover', 'admin', '')).code, 2)
  for (const [a, b] of [
    ['maya', 'leo'],
    ['admin', 'nobody'],
    ['admin', 'admin'],
  ] as const) {
    assert.equal((await app.host('recover', a, b)).code, 1)
  }
  const answer = success(await app.host('recover', 'admin', 'leo'))
  assert.partialDeepStrictEqual(answer, who)
  const version = id(answer, 'revision')
  assert.notEqual(version, f.revision)
  assert.equal(await app.pinned(version), version)
  await app.start(f.accounts)
  refused(await f.call('admin', 'whoami'), 'sign_in')
  refused(await f.call('leo', 'whoami'), 'sign_in')
  refused(
    await app.cli(
      'lost',
      ['login', f.users.admin.email, '--password-stdin'],
      f.users.admin.password,
    ),
    'sign_in',
  )
  success(await app.cli('leo', ['logout']))
  await f.login('leo')
  assert.partialDeepStrictEqual(await f.wait(run, 'failed', 'leo'), {
    attempts: 0,
    action: 'did_not_happen',
  })
  assert.deepEqual(await f.inbox(), [])
  assert.deepEqual(await f.get('maya', 'whoami'), { person: 'maya' })
  const events = await f.get('leo', 'audit.list')
  assert.partialDeepStrictEqual(events, [
    {
      actor: 'host',
      operation: 'person.recover',
      target: 'person/leo',
      outcome: 'replaced',
      revision: version,
    },
    {
      actor: 'host',
      operation: 'person.recover',
      target: 'person/admin',
      outcome: 'requested',
      revision: f.revision,
    },
    { actor: 'host', operation: 'workspace.install', revision: f.revision },
  ])
  assert.equal(f.receiver.attempts.length, 0)
})

test('the host cannot use emergency replacement while two active administrators remain', async (t) => {
  const files = workspace()
  files.admins.members.push('person/leo')
  const f = await fixture(true, files)
  t.after(f.close)
  await f.app.stop()
  assert.equal((await f.app.host('recover', 'admin', 'maya')).code, 1)
  await f.app.start(f.accounts)
  refused(await f.call('maya', 'audit.list'), 'forbidden')
  assert.equal((await f.app.pool.query('select * from administrator_recovery')).rowCount, 0)
})

test('restart finishes a recorded replacement before serving requests', async (t) => {
  const f = await fixture()
  t.after(f.close)
  const { app } = f
  await f.login('admin')
  await app.stop()
  await app.pool.query(`create function fail_recovery() returns trigger language plpgsql as $$
    begin raise exception 'failed evidence'; end $$;
    create trigger no_recovery before insert on audit_event for each row
      when(new.operation='person.recover' and new.outcome='replaced') execute function fail_recovery()`)
  assert.equal((await app.host('recover', 'admin', 'leo')).code, 1)
  assert.equal((await app.host('recover', 'admin', 'maya')).code, 1)
  assert.equal(
    (await app.pool.query('select * from administrator_recovery where revision is null')).rowCount,
    1,
  )
  assert.equal(
    (await app.pool.query('select * from workspace where revision=$1', [f.revision])).rowCount,
    1,
  )
  await app.pool.query('drop trigger no_recovery on audit_event')
  await app.start(f.accounts)
  refused(await f.call('admin', 'whoami'), 'sign_in')
  await f.login('leo')
  await f.get('leo', 'audit.list')
  assert.equal(
    (await app.pool.query("select * from audit_event where operation='person.recover'")).rowCount,
    2,
  )
})
