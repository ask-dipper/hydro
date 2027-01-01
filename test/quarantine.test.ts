import assert from 'node:assert/strict'
import { test } from 'node:test'
import { field, fixture, id } from './support/flow.ts'
import { attest, checkpoint, restoreJourney } from './support/quarantine.ts'
import { refused, success, result } from './support/headless.ts'
import { notebook } from './support/records.ts'
import { person, request } from './support/workspace.ts'

test('follow-up 13: reconciling an isolated restore does not replay any request, even after another crash', async () => {
  const done = await restoreJourney()
  assert.equal(done.shop_count, 1)
})

test('a new restore during recovery extends the loss window and invalidates review sign-in', async (t) => {
  const f = await fixture()
  t.after(f.close)
  const run = id(await f.get('maya', 'run.start', request()))
  await f.pending(run)
  const { begin, review, copy, login, call, get, decide } = await checkpoint(f)
  try {
    const first = success(await begin())
    const old = id(first, 'recovery')
    const setup = await copy.first([person('admin')])
    refusedHost(setup)
    assert.match(setup.stderr, /Recovery is active/)
    assert.equal(setup.stdout, '')
    await review()
    success(await login('admin'))
    await copy.stop()
    const start = new Date().toISOString()
    refusedHost(await begin('admin', f.revision, '2999-12-31T00:00:00Z'))
    const second = success(await begin('admin', f.revision, start))
    const next = id(second, 'recovery')
    assert.notEqual(old, next)
    assert.equal(id(first, 'snapshot'), id(second, 'snapshot'))
    assert.ok(Date.parse(id(second, 'isolated')) > Date.parse(id(first, 'isolated')))
    assert.equal((await copy.pool.query('select 1 from identity.session')).rowCount, 0)
    await review()
    refused(await call('status'), 'sign_in')
    success(await copy.cli('admin', ['logout']))
    success(await login('admin'))
    assert.partialDeepStrictEqual(await get('recovery.show'), {
      recovery: next,
      cases: old,
      total: 1,
      unresolved: 1,
    })
    assert.deepEqual(
      result(
        await decide(
          'action.settle',
          { run, outcome: 'did_not_happen', evidence: 'sandbox/no-refund' },
          'missing',
        ),
      ),
      { run },
    )
    refused(await decide('recovery.resume', attest(old), 'old'), 'stale')
    assert.deepEqual(result(await decide('recovery.resume', attest(next), 'new')), {
      recovery: next,
      restart_required: true,
    })
    assert.deepEqual(f.receiver.attempts, [])
  } finally {
    await copy.close()
  }
})

test('a data workspace can be isolated but cannot certify an automatic reconciliation', async (t) => {
  const f = await fixture(true, notebook())
  t.after(f.close)
  const { begin, review, copy, login, decide } = await checkpoint(f)
  try {
    const job = success(await begin())
    assert.deepEqual(field(job, 'blockers'), ['data_or_routines'])
    await review()
    success(await login('admin'))
    refused(await decide('recovery.resume', attest(id(job, 'recovery')), 'blocked'), 'blocked')
    await copy.stop()
    refusedHost(await copy.host())
  } finally {
    await copy.close()
  }
})
function refusedHost(reply: { code: number }) {
  assert.equal(reply.code, 1)
}
