/** Cases 3, 5 and 19 from docs/architecture. The shop's own count decides, not our status. */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createWorld, until, type World } from '../src/harness.ts'
import { crashPoints, type CrashPoint } from '../src/crash.ts'

const $180 = { order: '1042', cents: 18_000 } // needs approval from finance
const $50 = { order: '1042', cents: 5_000 }   // does not

async function world(t: TestContext, env = {}): Promise<World> {
  const w = await createWorld(env)
  t.after(() => w.end())
  return w
}
/** Gives a wrong second refund time to appear before we count. */
const settleDown = () => new Promise((r) => setTimeout(r, 600))

test('a refund waits for approval, then happens once', async (t) => {
  const w = await world(t)
  await w.startServer()
  const run = await w.kernel.request('maya', 'shop_basic', $180)
  await w.waitsFor(run, 'approval')
  assert.equal(await w.count('1042'), 0)
  await assert.rejects(w.kernel.decideApproval('maya', run, true), /own request/)
  await assert.rejects(w.kernel.decideApproval('leo', run, true), /not in finance/)
  await w.kernel.decideApproval('sam', run, true)
  await w.reaches(run, 'succeeded')
  assert.equal(await w.count('1042'), 1)
})

test('a small refund needs no approval; a rejected or expired one is never sent', async (t) => {
  const w = await world(t, { APPROVAL_TTL_MS: '1500' })
  await w.startServer()
  const small = await w.kernel.request('maya', 'shop_basic', { order: 'small', cents: 5_000 })
  await w.reaches(small, 'succeeded')
  const rejected = await w.kernel.request('maya', 'shop_basic', { order: 'rejected', cents: 18_000 })
  await w.waitsFor(rejected, 'approval')
  await w.kernel.decideApproval('sam', rejected, false)
  await w.reaches(rejected, 'failed')
  const expired = await w.kernel.request('maya', 'shop_basic', { order: 'expired', cents: 18_000 })
  await w.waitsFor(expired, 'approval')
  await w.killServer() // the deadline must survive a restart
  await w.startServer()
  await w.reaches(expired, 'failed')
  assert.equal((await w.shopLog()).refunds.length, 1)
})

// ---- Case 3: something changes while it waits --------------------------------

const changes: { name: string; sql: string; expect: 'stops' | 'asks again' | 'goes ahead'; sends: number; reason?: RegExp }[] = [
  { name: 'the requester loses access', sql: `delete from member where person='maya'`, expect: 'stops', sends: 0, reason: /may no longer/ },
  { name: 'the requester is suspended', sql: `update person set active=false where name='maya'`, expect: 'stops', sends: 0, reason: /may no longer/ },
  { name: 'the approver is suspended after approving', sql: `update person set active=false where name='sam'`, expect: 'asks again', sends: 0 },
  { name: 'a different group must approve', sql: `update policy set approver_group='operations'`, expect: 'asks again', sends: 1 },
  { name: 'the connection is removed', sql: `delete from connection where name='shop_basic'`, expect: 'stops', sends: 0, reason: /is gone/ },
  { name: 'the connection points to another store', sql: `update connection set account='safe.example' where name='shop_basic'`, expect: 'stops', sends: 0, reason: /now points to/ },
  { name: 'something unrelated changes', sql: `update connection set remembered_for_ms=5 where name='shop_safe'`, expect: 'goes ahead', sends: 1 },
]
for (const change of changes) {
  test(`case 3: ${change.name} → ${change.expect}`, async (t) => {
    const w = await world(t)
    await w.startServer()
    const run = await w.kernel.request('maya', 'shop_basic', $180)
    await w.waitsFor(run, 'approval')
    await w.killServer()
    // Approved while the server is down, then changed before it returns.
    await w.kernel.decideApproval('sam', run, true)
    assert.equal((await w.kernel.get(run)).status, 'queued')
    await w.kernel.changeAuthority('admin', change.sql)
    await w.startServer()
    if (change.expect === 'stops') {
      await w.reaches(run, 'failed')
      assert.match((await w.kernel.get(run)).reason!, change.reason!)
    } else if (change.expect === 'goes ahead') {
      await w.reaches(run, 'succeeded')
      const { checked } = await w.kernel.get(run) as { checked: { access_version: number; approval: string } }
      assert.equal(checked.access_version, 2)
      assert.ok(checked.approval)
    } else {
      const group = await until('a new approval request', async () =>
        (await w.pool.query(`select grp from approval where state='pending'`)).rows[0]?.grp)
      assert.equal(await w.count('1042'), 0)
      if (group === 'operations') {
        await assert.rejects(w.kernel.decideApproval('sam', run, true), /not in operations/)
        await w.kernel.decideApproval('olga', run, true)
        await w.reaches(run, 'succeeded')
      }
    }
    await settleDown()
    assert.equal((await w.shopLog()).refunds.length, change.sends)
  })
}

// ---- Case 5: crash at every point --------------------------------------------

const outcomes: Record<CrashPoint, { basic: [string, number]; safe: [string, number] }> = {
  before_delivery_marked: { basic: ['succeeded', 1], safe: ['succeeded', 1] },
  before_sending_saved: { basic: ['succeeded', 1], safe: ['succeeded', 1] },
  before_request: { basic: ['needs_review', 0], safe: ['succeeded', 1] },
  before_outcome_saved: { basic: ['needs_review', 1], safe: ['succeeded', 1] },
  after_outcome_saved: { basic: ['succeeded', 1], safe: ['succeeded', 1] },
}
for (const point of crashPoints) for (const kind of ['basic', 'safe'] as const) {
  const [status, count] = outcomes[point][kind]
  test(`case 5: crash ${point}, shop_${kind} → ${status}, ${count} refund(s)`, async (t) => {
    const w = await world(t)
    await w.startServer({ crashAt: point })
    const run = await w.kernel.request('maya', `shop_${kind}`, $50)
    await w.crashed()
    await w.startServer()
    await w.reaches(run, status)
    await w.killServer() // and once more, for good measure
    await w.startServer()
    await settleDown()
    assert.equal(await w.count('1042'), count)
    assert.equal((await w.kernel.get(run)).status, status)
  })
}

for (const kind of ['basic', 'safe'] as const) {
  test(`case 5: the shop accepts, we crash, cancel, restart and rerun (shop_${kind})`, async (t) => {
    const w = await world(t)
    await w.startServer({ crashAt: 'before_outcome_saved' })
    const first = await w.kernel.request('maya', `shop_${kind}`, $50)
    await w.crashed()
    await w.kernel.cancel('maya', first)
    await w.startServer()
    await w.reaches(first, 'needs_review')
    const second = await w.kernel.rerun('maya', first)
    await w.waitsFor(second, 'earlier_attempt')
    assert.equal(await w.count('1042'), 1)

    // A person looks in the shop and finds it. The rerun must now ask, not send.
    await assert.rejects(w.kernel.settle('maya', first, true, 'saw it'), /may not settle/)
    await assert.rejects(w.kernel.settle('sam', first, true, ' '), /Say what you found/)
    await w.kernel.settle('sam', first, true, 'Refund shop_1 is on the order page')
    assert.equal((await w.kernel.get(first)).status, 'canceled')
    await w.waitsFor(second, 'repeat_decision')
    await w.kernel.answerRepeat('maya', second, false)
    await w.reaches(second, 'failed')
    await settleDown()
    assert.equal(await w.count('1042'), 1)
  })
}

// ---- Case 19: a second attempt while the first is in flight or uncertain -----

test('case 19: rerun before the server notices the crash, nothing had been sent', async (t) => {
  const w = await world(t)
  await w.startServer({ crashAt: 'before_request' })
  const first = await w.kernel.request('maya', 'shop_basic', $50)
  await w.crashed()
  await w.kernel.cancel('maya', first)
  const second = await w.kernel.rerun('maya', first) // first is still "sending"
  await w.startServer()
  await w.waitsFor(second, 'earlier_attempt')
  await w.reaches(first, 'needs_review')
  assert.equal(await w.count('1042'), 0)
  await w.kernel.settle('sam', first, false, 'No refund on the order page')
  await w.reaches(second, 'succeeded') // held attempt continues by itself
  assert.equal(await w.count('1042'), 1)
})

test('case 19: an identical request is held while the first is in flight', async (t) => {
  const w = await world(t)
  await w.shop({ mode: 'hang_after_accepting' })
  await w.startServer()
  const first = await w.kernel.request('maya', 'shop_basic', $50)
  await w.reaches(first, 'running')
  const second = await w.kernel.request('leo', 'shop_basic', $50)
  const different = await w.kernel.request('leo', 'shop_basic', { order: '2000', cents: 5_000 })
  await w.waitsFor(second, 'earlier_attempt')
  await w.reaches(different, 'running') // other orders are not held up
  await w.killServer()
  await w.shop({ mode: 'normal' })
  await w.startServer()
  await w.reaches(first, 'needs_review')
  assert.equal(await w.count('1042'), 1)
  await w.kernel.settle('sam', first, true, 'Found it')
  await w.waitsFor(second, 'repeat_decision') // after doubt, even a separate request asks
  await w.kernel.answerRepeat('leo', second, true)
  await w.reaches(second, 'succeeded')
  assert.equal(await w.count('1042'), 2, 'a person asked for the second one')
})

test('case 19: 20 identical requests at once never overlap', async (t) => {
  const w = await world(t)
  await w.shop({ mode: 'hang_after_accepting' })
  await w.startServer()
  const runs = await Promise.all(Array.from({ length: 20 }, () => w.kernel.request('maya', 'shop_basic', $50)))
  await new Promise((r) => setTimeout(r, 1500))
  assert.equal(await w.count('1042'), 1)
  const states = await Promise.all(runs.map(async (r) => (await w.kernel.get(r)).state))
  assert.equal(states.filter((s) => s === 'sending').length, 1)
})

test('case 19: safe repeats stop when the shop may have forgotten the key', async (t) => {
  const w = await world(t)
  await w.pool.query(`update connection set remembered_for_ms=300 where name='shop_safe'`)
  await w.shop({ rememberMs: 300 })
  await w.startServer({ crashAt: 'before_outcome_saved' })
  const run = await w.kernel.request('maya', 'shop_safe', $50)
  await w.crashed()
  await new Promise((r) => setTimeout(r, 400))
  await w.startServer()
  await w.reaches(run, 'needs_review')
  assert.equal(await w.count('1042'), 1)
})

test('case 19: access lost after a crash means no resend, and no claim that it failed', async (t) => {
  const w = await world(t)
  await w.startServer({ crashAt: 'before_outcome_saved' })
  const run = await w.kernel.request('maya', 'shop_safe', $50)
  await w.crashed()
  await w.kernel.changeAuthority('admin', `update person set active=false where name='maya'`)
  await w.startServer()
  await w.reaches(run, 'needs_review')
  assert.equal((await w.shopLog()).requests, 1)
})

// ---- The shop misbehaves -----------------------------------------------------

test('an error after accepting: uncertain at one shop, repeated safely at the other', async (t) => {
  const w = await world(t)
  await w.shop({ mode: 'error_after_accepting' })
  await w.startServer()
  const basic = await w.kernel.request('maya', 'shop_basic', { order: 'b', cents: 5_000 })
  const safe = await w.kernel.request('maya', 'shop_safe', { order: 's', cents: 5_000 })
  await w.reaches(basic, 'needs_review')
  await w.reaches(safe, 'succeeded')
  assert.equal(await w.count('b'), 1)
  assert.equal(await w.count('s'), 1)
})

test('a clear refusal fails, and rerunning it works', async (t) => {
  const w = await world(t)
  await w.shop({ mode: 'refuse' })
  await w.startServer()
  const run = await w.kernel.request('maya', 'shop_basic', $50)
  await w.reaches(run, 'failed')
  await w.shop({ mode: 'normal' })
  const again = await w.kernel.rerun('maya', run)
  await w.reaches(again, 'succeeded')
  assert.equal(await w.count('1042'), 1)
  const third = await w.kernel.rerun('maya', run) // the same chain already succeeded
  await w.waitsFor(third, 'repeat_decision')
  assert.equal(await w.count('1042'), 1)
})

// ---- Proof 2: upgrade while waiting ------------------------------------------

test('a refund waiting for approval finishes on a newer release', async (t) => {
  const w = await world(t)
  await w.startServer({ release: 1 })
  const run = await w.kernel.request('maya', 'shop_basic', $180)
  await w.waitsFor(run, 'approval')
  await w.killServer()
  await w.startServer({ release: 2 })
  await w.kernel.decideApproval('sam', run, true)
  await w.reaches(run, 'succeeded')
  assert.equal(await w.count('1042'), 1)
  const { rows } = await w.pool.query(`select function_name from dbos.operation_outputs where workflow_uuid=$1`, [run])
  assert.ok(rows.some((r) => r.function_name === 'note_release'), 'the new step ran on the old refund')
})

test('two separate requests for the same refund both go out', async (t) => {
  // This is what the spec says today. Whether refunds should behave this way is an open question.
  const w = await world(t)
  await w.startServer()
  for (const person of ['maya', 'leo']) await w.reaches(await w.kernel.request(person, 'shop_basic', $50), 'succeeded')
  assert.equal(await w.count('1042'), 2)
})
