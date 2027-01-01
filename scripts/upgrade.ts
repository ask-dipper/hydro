// Upgrades two disposable installations while approval waits. Run by hand: needs Docker,
// both revisions in local Git history and their packages in the local pnpm store.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { notes } from '../packages/work/test/editable-fixture.ts'
import { sign } from '../test/support/changes.ts'
import { field, fixture, id, until } from '../test/support/flow.ts'
import { refused, result } from '../test/support/headless.ts'
import { request, workspace } from '../test/support/workspace.ts'

const base = '7051e363efbe6a048e2bf7f27aea0455b93aaa56'
const prior = '97558f0c9d38090ab4e9b7d860ee90a1be2efa00'
const current = resolve(import.meta.dirname, '..')
const run = promisify(execFile)

/** Unpacks and installs the past revision, without a worktree, the network or install scripts. */
async function unpack(directory: string, from: string) {
  const archive = join(directory, from + '.tar')
  const past = join(directory, 'past')
  await mkdir(past)
  await run('git', ['archive', '--format=tar', '--output', archive, from], { cwd: current })
  await run('tar', ['-xf', archive, '-C', past])
  await run('pnpm', ['install', '--offline', '--ignore-scripts', '--frozen-lockfile'], {
    cwd: past,
    env: { PATH: process.env['PATH'], HOME: process.env['HOME'], CI: 'true' },
    timeout: 120_000,
  })
  return past
}

// Create and edit on the older server. All comparisons after restart
// use the original CLI session and the public history, not table rows.
async function oldNotes(f: Awaited<ReturnType<typeof fixture>>) {
  await f.login('admin')
  const write = { dataset: 'notes', revision: f.revision }
  const fields = { title: 'First', score: 15, area: 'east' }
  const record = id(await f.get('admin', 'record.create', { ...write, fields }), 'record')
  result(
    await sign(f, 'admin', 'record.decide', {
      ...write,
      record,
      base: 1,
      fields: { state: 'ready' },
    }),
  )
  await f.get('admin', 'record.update', {
    ...write,
    edits: [{ record, base: 2, fields: { score: 45 } }],
  })
  const history = () => f.get('admin', 'record.history', { dataset: write.dataset, record })
  const earlier = await history()
  assert.ok(Array.isArray(earlier))
  assert.equal(earlier.length, 3)
  assert.partialDeepStrictEqual(earlier, [
    { version: 3, values: { score: 45, state: 'open' } },
    { version: 2, values: { ...fields, state: 'ready' }, decided: true },
  ])
  return async () => {
    assert.deepEqual(await history(), earlier)
    const input = { ...write, record, base: 3, from: 2 }
    assert.deepEqual(await f.get('admin', 'record.restore', input), {
      record,
      version: 4,
      restored_from: 2,
      reset: [],
      merged: false,
    })
    const final = await history()
    assert.ok(Array.isArray(final))
    assert.deepEqual(final.slice(1), earlier)
    assert.partialDeepStrictEqual(final[0], {
      version: 4,
      restored_from: 2,
      values: { ...fields, state: 'open' },
      decided: false,
    })
    console.log(
      'Three old record versions unchanged. Restored the fields, not the decision, as version 4.',
    )
  }
}

// The older server attached a manual finding only to blockers the
// worker had already seen. Preserve a pending duplicate across upgrade
// without ever letting that server try to send it.
async function settledBeforeUpgrade(past: string) {
  const f = await fixture(false, { ...workspace(), notes: notes() }, past)
  try {
    const verifyNotes = await oldNotes(f)
    const first = id(await f.get('maya', 'run.start', request()))
    const waiting = id(await f.get('maya', 'run.start', request(2500)))
    const oldApproval = await f.pending(waiting)
    f.receiver.next('fail')
    await f.decide(await f.pending(first))
    await f.wait(first, 'needs_review')
    assert.partialDeepStrictEqual(await f.show(waiting), { held_by: null, reason: 'approval' })
    const finding = { run: first, outcome: 'did_not_happen', evidence: 'test/receiver/absent' }
    assert.deepEqual(result(await sign(f, 'sam', 'action.settle', finding)), { run: first })
    assert.equal(f.receiver.accepted.length, 0)
    await f.app.stop()
    await rm(past, { recursive: true })
    f.app.use(current)
    await f.app.start(f.accounts)
    await f.decide(oldApproval)
    const next = await until(
      () => f.show(waiting),
      (view) => field(view, 'reason') === 'confirmation' || field(view, 'action') !== 'ready',
    )
    assert.partialDeepStrictEqual(next, { state: 'waiting', reason: 'confirmation', attempts: 0 })
    const release = await f.pending(waiting, 'maya')
    assert.deepEqual(field(release, 'settled_absent'), [first])
    await f.decide(release, 'maya', 'reject')
    await f.wait(waiting, 'failed')
    assert.equal(f.receiver.attempts.length, 1)
    assert.equal(f.receiver.accepted.length, 0)

    // The migration must not ask future requests about an absence.
    const later = id(await f.get('maya', 'run.start', request(3000)))
    const review = await f.pending(later)
    await f.restart()
    await f.decide(review)
    await f.wait(later, 'succeeded')
    assert.deepEqual(
      f.receiver.accepted.map((a) => a.body),
      [request(3000).input],
    )
    console.log(
      'Old settlement: no send after the old approval. A new request needed no extra release.',
    )
    await verifyNotes()
    assert.equal(f.receiver.attempts.length, 2)
  } finally {
    await f.close()
  }
}

const directory = await mkdtemp(join(tmpdir(), 'dipper-upgrade-'))
try {
  const past = await unpack(directory, base)
  console.log('Installed past revision', base)
  const f = await fixture(true, workspace(), past)
  try {
    const { app, receiver, users } = f
    /** Everything saved about the request. An upgrade may add columns, but not change these. */
    const saved = async () => {
      const { rows } = await app.pool.query<Record<string, unknown>>(
        `select to_jsonb(r) run,to_jsonb(a) action,to_jsonb(d) decision
        from run r join action_record a on a.run=r.id join decision d on d.run=r.id`,
      )
      assert.equal(rows.length, 1)
      return rows[0]
    }

    const started = await f.get('maya', 'run.start', request(), 'upgrade')
    const refund = id(started)
    const item = await f.pending(refund)
    const waiting = await f.show(refund)
    assert.partialDeepStrictEqual(waiting, { state: 'waiting', attempts: 0, revision: f.revision })
    await app.stop()
    const before = await saved()
    console.log('Past server stopped. Run', refund, 'waits for approval.')

    // Gone before the current version starts, so nothing can still be running from it.
    await rm(past, { recursive: true })
    const { url } = app
    app.use(current)
    await app.start(f.accounts)
    assert.equal(app.url, url)
    console.log('Current working tree started on the same database.')

    // Nobody signs in again: these calls use the sessions that the past CLI saved.
    assert.partialDeepStrictEqual(await f.inbox(), [item])
    assert.equal((await f.inbox()).length, 1)
    assert.partialDeepStrictEqual(await f.show(refund), waiting)
    assert.deepEqual(await f.get('maya', 'run.start', request(), 'upgrade'), started)
    assert.partialDeepStrictEqual(await saved(), before)
    assert.equal(receiver.attempts.length, 0)
    console.log('Same sessions, request and decision. Nothing was sent.')

    await f.decide(item)
    const done = await f.wait(refund, 'succeeded')
    const decision = id(field(item, 'request'), 'id')
    assert.partialDeepStrictEqual(done, {
      action: 'happened',
      attempts: 1,
      revision: f.revision,
      outside_id: receiver.accepted[0]?.id,
      decisions: [{ id: decision, responder: 'sam', state: 'approved' }],
    })
    const answer = { id: decision, choice: 'approve' }
    refused(await f.call('sam', 'approval.decide', answer, undefined, users.sam.password), 'stale')
    assert.deepEqual(await f.get('maya', 'run.start', request(), 'upgrade'), started)

    // A crash after the effect must not repeat it.
    await f.restart()
    assert.deepEqual(await f.show(refund), done)
    assert.deepEqual(await f.inbox(), [])
    assert.equal(receiver.attempts.length, 1)
    assert.equal(receiver.accepted.length, 1)
    assert.deepEqual(receiver.accepted[0]?.body, request().input)
    assert.equal(receiver.accepted[0]?.key, field(field(before, 'action'), 'outside_key'))
    console.log('Approved after the upgrade. The shop accepted exactly one refund.')
  } finally {
    await f.close()
  }
  const beforeFix = await unpack(directory, prior)
  console.log('Installed before the settlement fix', prior)
  await settledBeforeUpgrade(beforeFix)
} finally {
  await rm(directory, { recursive: true, force: true })
}
