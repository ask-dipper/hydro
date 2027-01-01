import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import { field, id, type fixture } from './flow.ts'
import { headless, refused, result, success } from './headless.ts'
import { request } from './workspace.ts'
import { sign } from './changes.ts'
import { enroll, mcpWorkspace } from './mcp.ts'
import { fixture as launch } from './flow.ts'

type F = Awaited<ReturnType<typeof fixture>>
// A cold physical copy under the fixture login. This login can only clone
// its own disposable test database. Its existing disposer drops both.
export async function checkpoint(f: F) {
  await f.app.stop()
  const connection = f.app.pool.options.connectionString
  assert.ok(connection)
  const target = new URL(connection)
  const source = target.pathname.slice(1)
  assert.match(source, /^test_[a-f0-9]{16}$/)
  const name = 'copy_' + randomBytes(8).toString('hex')
  const at = new Date().toISOString()
  await f.app.pool.query('create database ' + name + ' template ' + source)
  target.pathname = '/' + name
  const copy = await headless(undefined, { url: target.href, close: async () => {} })
  try {
    await promisify(execFile)('git', ['clone', '--quiet', '--mirror', f.app.repo, copy.repo])
  } catch (error) {
    await copy.close()
    throw error
  }
  const review = () => copy.start({}, undefined, undefined, 'review')
  const begin = (person = 'admin', revision = f.revision, snapshot = at) =>
    copy.host('quarantine', person, revision, snapshot)
  const login = (name: 'admin' | 'maya') =>
    copy.cli(name, ['login', f.users[name].email, '--password-stdin'], f.users[name].password)
  const call = (op: string, input: unknown = {}, key?: string, password?: string) =>
    copy.cli(
      'admin',
      [
        ...op.split('.'),
        '--input',
        JSON.stringify(input),
        ...(key ? ['--key', key] : []),
        ...(password ? ['--password-stdin'] : []),
      ],
      password,
    )
  const get = async (op: string, input?: unknown) => result(await call(op, input))
  const decide = (op: string, input: object, key: string) =>
    call(op, input, key, f.users.admin.password)
  return { at, copy, begin, review, login, call, get, decide }
}

export const attest = (recovery: string) => ({
  recovery,
  evidence: 'sandbox/checked-all-accounts',
  writer_isolated: true,
  access_reviewed: true,
  no_missing_requests: true,
})
export async function restoreJourney(report: (message: string) => void = () => {}) {
  const f = await launch(true, mcpWorkspace())
  try {
    return await exercise(f, report)
  } finally {
    await f.close()
  }
}

async function exercise(f: F, report: (message: string) => void) {
  const { outside } = await enroll(f, ['run.preview'])
  await outside.close()
  const run = id(await f.get('maya', 'run.start', request(), 'first'))
  const other = id(await f.get('maya', 'run.start', request(), 'second'))
  const pending = await f.pending(run)
  await f.pending(other)
  const t = await checkpoint(f)
  const { copy, review, begin, login, get, call, decide } = t
  try {
    report('Two refunds for one order are waiting. Copied Postgres and all Git refs.')
    await f.app.start(f.accounts)
    // The replacement does not know this approval or receipt. The original
    // has two requests for the same order. Only one ever reached the shop.
    await f.decide(pending)
    await f.wait(run, 'succeeded')
    const [payment] = f.receiver.accepted
    assert.ok(payment)
    assert.equal(f.receiver.attempts.length, 1)
    await f.login('admin')
    assert.deepEqual(result(await sign(f, 'admin', 'person.suspend', { person: 'maya' })), {
      person: 'maya',
    })
    await f.app.stop()
    report(
      'After the copy, the shop accepted one payment and Maya lost access. Stopped the original.',
    )
    const people = async () => (await copy.pool.query('select id from identity.session')).rowCount
    assert.ok(Number(await people()) >= 2)
    const grants = async () =>
      (await copy.pool.query('select 1 from agent_grant where revoked_at is null')).rowCount
    assert.equal(await grants(), 1)
    for (const bad of [
      await begin('maya'),
      await begin('admin', '0'.repeat(40)),
      await begin('admin', f.revision, ''),
    ])
      assert.notEqual(bad.code, 0)
    const started = success(await begin())
    const recovery = id(started, 'recovery')
    assert.deepEqual(field(started, 'blockers'), [])
    assert.equal(await people(), 0)
    assert.equal(await grants(), 0)
    assert.equal((await copy.pool.query('select 1 from agent_token')).rowCount, 0)
    assert.equal((await copy.pool.query('select 1 from device_request')).rowCount, 0)
    assert.equal((await copy.host('recover', 'admin', 'maya')).code, 1)
    assert.equal((await copy.host()).code, 1)
    await assert.rejects(copy.start(f.accounts, undefined, undefined, 'review'), /Unable to start/)
    await review()
    refused(await login('maya'), 'sign_in')
    success(await login('admin'))
    assert.partialDeepStrictEqual(await get('status'), {
      worker: false,
      warehouse: 'not_configured',
      workspace: f.revision,
    })
    assert.partialDeepStrictEqual(await get('recovery.show'), {
      recovery,
      reviewer: 'admin',
      total: 2,
      unsettled: 2,
      unresolved: 2,
      connections: ['connection/shop'],
      accounts: [{ connection: 'connection/shop', account: 'sandbox' }],
      active: [
        { person: 'admin', groups: ['group/admins'] },
        { person: 'maya', groups: ['group/support'] },
      ],
    })
    refused(await decide('person.suspend', { person: 'admin' }, 'self'), 'forbidden')
    refused(await decide('person.activate', { person: 'maya' }, 'activate'), 'unknown_operation')
    assert.deepEqual(result(await decide('person.suspend', { person: 'maya' }, 'block')), {
      person: 'maya',
    })
    const peopleNow = field(await get('recovery.show'), 'active')
    assert.ok(Array.isArray(peopleNow))
    assert.deepEqual(
      peopleNow.map((p) => id(p, 'person')),
      ['admin', 'leo', 'sam'],
    )
    report(
      'Quarantined the copy. No worker or MCP. Removed restored sessions and grants. Suspended Maya before reopening.',
    )
    const resume = attest(recovery)
    refused(await decide('recovery.resume', resume, 'resume'), 'blocked')
    refused(
      await decide(
        'approval.decide',
        { id: id(field(pending, 'request'), 'id'), choice: 'approve' },
        'approve',
      ),
      'unknown_operation',
    )
    refused(await call('run.start', request()), 'unknown_operation')
    assert.equal((await fetch(copy.url + '/.well-known/oauth-authorization-server')).status, 404)
    const items = await get('inbox.list', { section: 'settlements' })
    assert.ok(Array.isArray(items))
    assert.deepEqual(items.map((i) => id(field(i, 'request'))).sort(), [run, other].sort())
    assert.partialDeepStrictEqual(await get('action.show', { run }), {
      action: 'unknown',
      recovery,
      last_known: 'ready',
      attempts: 0,
      outside_key: payment.key,
      settlement: null,
    })
    const paid = {
      run,
      outcome: 'happened',
      outside_id: payment.id,
      evidence: 'sandbox/confirmed-refund',
    }
    refused(await call('action.settle', paid, 'paid', 'not-the-password'), 'presence_failed')
    assert.deepEqual(result(await decide('action.settle', paid, 'paid')), { run })
    await copy.stop(true)
    const ordinary = await copy.host()
    assert.equal(ordinary.code, 1)
    assert.match(ordinary.stderr, /Recovery is active/)
    await review()
    assert.partialDeepStrictEqual(await get('recovery.show'), {
      recovery,
      total: 2,
      unsettled: 1,
      unresolved: 1,
    })
    assert.deepEqual(result(await call('action.settle', paid, 'paid')), { run })
    assert.partialDeepStrictEqual(await get('action.show', { run }), {
      action: 'happened',
      outside_id: payment.id,
      attempts: 0,
      last_known: 'ready',
      settlement: { outcome: 'happened', responder: 'admin' },
    })
    refused(await decide('recovery.resume', resume, 'resume'), 'blocked')
    const absent = { run: other, outcome: 'did_not_happen', evidence: 'sandbox/other-not-found' }
    assert.deepEqual(result(await decide('action.settle', absent, 'absent')), { run: other })
    assert.deepEqual(await get('inbox.list', { section: 'settlements' }), [])
    refused(
      await decide('recovery.resume', { ...resume, no_missing_requests: false }, 'resume'),
      'invalid_input',
    )
    refused(await call('recovery.resume', resume, 'resume', 'not-the-password'), 'presence_failed')
    report('Restarted mid-review. Matched one payment to its key and settled the other as absent.')
    const released = await decide('recovery.resume', resume, 'resume')
    assert.deepEqual(result(released), { recovery, restart_required: true })
    assert.partialDeepStrictEqual(await get('status'), { worker: false })
    refused(await call('run.start', request()), 'unknown_operation')
    await copy.stop()
    await copy.start(f.accounts)
    refused(await call('status'), 'sign_in')
    refused(await login('maya'), 'sign_in')
    success(await copy.cli('admin', ['logout']))
    success(await login('admin'))
    assert.partialDeepStrictEqual(await get('status'), { worker: true })
    const visible = await get('run.show', { run })
    assert.partialDeepStrictEqual(visible, {
      state: 'succeeded',
      reason: 'settled',
      action: 'happened',
      attempts: 0,
      outside_id: payment.id,
      decisions: [{ state: 'withdrawn' }],
    })
    assert.partialDeepStrictEqual(await get('run.show', { run: other }), {
      state: 'failed',
      action: 'did_not_happen',
      attempts: 0,
    })
    const history = await get('audit.list', { limit: 100 })
    assert.ok(Array.isArray(history))
    for (const [operation, actor, outcome] of [
      ['recovery.begin', 'host', 'paused'],
      ['action.settle', 'person/admin', 'ok'],
      ['recovery.resume', 'person/admin', 'ok'],
    ])
      assert.ok(
        history.some(
          (e) =>
            field(e, 'operation') === operation &&
            field(e, 'actor') === actor &&
            field(e, 'outcome') === outcome,
        ),
      )
    assert.equal(f.receiver.attempts.length, 1)
    assert.equal(f.receiver.accepted.length, 1)
    report(
      'Resumed after fresh proof, then restarted separately. Reviewer had to sign in again. Maya is still suspended. No replay.',
    )
    return {
      recovery,
      run,
      paid: 1,
      absent: 1,
      restored_attempts: 0,
      shop_count: f.receiver.accepted.length,
    }
  } finally {
    await copy.close()
  }
}
