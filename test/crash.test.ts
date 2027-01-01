import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Agent, IncomingMessage, request as http } from 'node:http'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { field, fixture, id, until } from './support/flow.ts'
import { refused, result } from './support/headless.ts'
import { request } from './support/workspace.ts'

type Fixture = Awaited<ReturnType<typeof fixture>>
const pause = new URL('./support/pause-send.ts', import.meta.url).href

async function interrupt(f: Fixture, where: 'before' | 'after', order = '1042') {
  const run = id(await f.get('maya', 'run.start', request(5000, order), 'start-' + order))
  const item = await f.pending(run)
  const initial = f.receiver.accepted.length
  if (where === 'before') {
    await f.app.stop()
    await f.app.start(f.accounts, pause)
  } else f.receiver.next('hold')
  await f.decide(item)
  if (where === 'before')
    await until(
      async () => f.app.logs,
      (s) => s.includes('paused-before-io'),
    )
  else
    await until(
      async () => f.receiver.accepted.length,
      (n) => n === initial + 1,
    )
  assert.partialDeepStrictEqual(await f.show(run), { action: 'sending', attempts: 1 })
  return run
}

async function cancelAndRepeat(f: Fixture, run: string) {
  assert.deepEqual(await f.get('maya', 'run.cancel', { run }), { run })
  const starts = await Promise.all(
    [1, 2, 3].map(() => f.get('maya', 'run.rerun', { run }, 'restart')),
  )
  const next = id(starts[0])
  for (const start of starts) assert.deepEqual(start, { run: next })
  assert.notEqual(run, next)
  assert.partialDeepStrictEqual(await f.wait(next, 'waiting'), {
    rerun_of: run,
    held_by: run,
    reason: 'held',
    action: 'ready',
    attempts: 0,
  })
  return next
}

for (const where of ['before', 'after'] as const) {
  test(
    'unsafe: cancel and repeat while sending ' +
      where +
      ' acceptance, then kill and settle with evidence',
    async (t) => {
      const f = await fixture(false)
      t.after(f.close)
      const { app, receiver, users } = f
      const run = await interrupt(f, where)
      const count = where === 'before' ? 0 : 1
      const next = await cancelAndRepeat(f, run)
      await f.restart()
      assert.partialDeepStrictEqual(await f.wait(run, 'needs_review'), {
        action: 'unknown',
        cancel_requested: true,
        attempts: 1,
      })
      assert.partialDeepStrictEqual(await f.show(next), { held_by: run, reason: 'held' })
      assert.equal(receiver.attempts.length, count)
      assert.equal(receiver.accepted.length, count)
      assert.deepEqual(await f.inbox('maya'), [])
      const review = await f.pending(run)
      assert.partialDeepStrictEqual(review, {
        request: { kind: 'settlement', state: 'unknown' },
        cancel_requested: true,
      })
      refused(await f.call('maya', 'action.show', { run }), 'forbidden')
      const facts = await f.get('sam', 'action.show', { run })
      assert.partialDeepStrictEqual(facts, { action: 'unknown', attempts: 1, settlement: null })
      if (where === 'after') assert.equal(field(facts, 'outside_key'), receiver.accepted[0]?.key)
      await f.restart()
      assert.deepEqual(await f.inbox(), [review])
      const evidence = 'shop-check:1042'
      const finding =
        where === 'after'
          ? { run, outcome: 'happened', outside_id: receiver.accepted[0]?.id, evidence }
          : { run, outcome: 'did_not_happen', evidence }
      refused(await f.call('sam', 'action.settle', { ...finding, evidence: '' }), 'invalid_input')
      refused(
        await f.call('maya', 'action.settle', finding, undefined, users.maya.password),
        'forbidden',
      )
      refused(
        await f.call('sam', 'action.settle', finding, undefined, users.maya.password),
        'presence_failed',
      )
      const reply = await f.call('sam', 'action.settle', finding, 'lookup', users.sam.password)
      assert.deepEqual(result(reply), { run })
      assert.match(reply.stderr, /shop-check:1042/)
      assert.deepEqual(await f.get('sam', 'action.settle', finding, 'lookup'), { run })
      refused(await f.call('sam', 'action.settle', finding, undefined, users.sam.password), 'stale')
      assert.partialDeepStrictEqual(await f.show(run), {
        action: finding.outcome,
        state: 'canceled',
        reason: 'settled',
      })
      assert.partialDeepStrictEqual(await f.get('sam', 'action.show', { run }), {
        settlement: { responder: 'sam', outcome: finding.outcome, evidence },
      })
      if (where === 'after') {
        const follow = await f.pending(next, 'maya')
        assert.partialDeepStrictEqual(follow, {
          request: { kind: 'confirmation' },
          earlier: [{ run, input: request().input }],
        })
        assert.deepEqual(await f.inbox(), [])
        await f.decide(follow, 'maya', 'reject')
        await f.wait(next, 'failed')
      } else {
        const follow = await f.pending(next, 'maya')
        assert.partialDeepStrictEqual(follow, {
          request: { kind: 'confirmation' },
          settled_absent: [run],
        })
        assert.deepEqual(field(follow, 'earlier'), [])
        assert.deepEqual(await f.inbox(), [])
        await f.decide(follow, 'maya')
        assert.partialDeepStrictEqual(await f.pending(next), { request: { kind: 'approval' } })
        await f.get('maya', 'run.cancel', { run: next })
        await f.wait(next, 'canceled')
      }
      assert.equal(receiver.attempts.length, count)
      assert.equal(receiver.accepted.length, count)
      assert.ok(!app.logs.includes(evidence))
    },
  )
}

test('safe: restart on both sides of acceptance with the same outside key and exact payload', async (t) => {
  const f = await fixture()
  t.after(f.close)
  const { receiver } = f
  for (const where of ['before', 'after'] as const) {
    const run = await interrupt(f, where, where)
    const first = await f.get('sam', 'action.show', { run })
    await f.restart()
    const done = await f.wait(run, 'succeeded')
    const accepted = receiver.accepted.filter((a) => a.key === field(first, 'outside_key'))
    assert.equal(accepted.length, 1)
    assert.deepEqual(accepted[0]?.body, request(5000, where).input)
    assert.partialDeepStrictEqual(done, {
      attempts: 2,
      action: 'happened',
      outside_id: accepted[0]?.id,
    })
    const deliveries = receiver.attempts.filter((a) => a.key === accepted[0]?.key)
    assert.equal(deliveries.length, where === 'before' ? 1 : 2)
    for (const attempt of deliveries) assert.deepEqual(attempt.body, accepted[0]?.body)
  }
  assert.equal(receiver.accepted.length, 2)
  assert.equal(receiver.attempts.length, 3)
})

test('even safe delivery cannot resume under cancellation, missing account or expired key', async (t) => {
  const f = await fixture()
  t.after(f.close)
  const { app, receiver, accounts } = f
  for (const mode of ['cancel', 'removed', 'expired'] as const) {
    const run = await interrupt(f, 'after', mode)
    if (mode === 'cancel') await cancelAndRepeat(f, run)
    await app.stop(true)
    const shortened = { sandbox: { ...accounts.sandbox, rememberedSeconds: 1 } }
    await app.start(mode === 'removed' ? {} : mode === 'expired' ? shortened : accounts)
    assert.partialDeepStrictEqual(await f.wait(run, 'needs_review'), {
      action: 'unknown',
      attempts: 1,
      reason: mode === 'removed' ? 'blocked' : mode === 'expired' ? 'expired_key' : 'canceled',
    })
    await f.restart()
    assert.partialDeepStrictEqual(await f.show(run), { action: 'unknown', attempts: 1 })
    assert.partialDeepStrictEqual(await f.pending(run), { request: { kind: 'settlement' } })
  }
  assert.equal(receiver.attempts.length, 3)
  assert.equal(receiver.accepted.length, 3)
})

test('a repeat refused after a crash cannot erase an uncertain first attempt', async (t) => {
  const f = await fixture()
  t.after(f.close)
  const run = await interrupt(f, 'after')
  f.receiver.next('refuse')
  await f.restart()
  assert.partialDeepStrictEqual(await f.wait(run, 'needs_review'), {
    action: 'unknown',
    attempts: 2,
  })
  const next = await cancelAndRepeat(f, run)
  await f.restart()
  assert.partialDeepStrictEqual(await f.show(run), {
    action: 'unknown',
    state: 'needs_review',
    cancel_requested: true,
  })
  assert.partialDeepStrictEqual(await f.show(next), { held_by: run })
  assert.equal(f.receiver.accepted.length, 1)
  assert.equal(f.receiver.attempts.length, 2)
})

test('repeated stop signals let a request and a send finish, with one notice', async (t) => {
  const f = await fixture()
  t.after(f.close)
  const run = await interrupt(f, 'after')
  const input = JSON.stringify({ email: 'nobody@example.com', password: 'not-a-password' })
  const slow = http(f.app.url + '/v1/login', {
    method: 'POST',
    // Kept open by the client, as a browser or an agent would.
    agent: new Agent({ keepAlive: true }),
    headers: {
      'content-type': 'application/json',
      'content-length': input.length,
      expect: '100-continue',
    },
  })
  const reply: Promise<unknown[]> = once(slow, 'response')
  // Wait for the server to acknowledge this request, not a guessed delay.
  await once(slow, 'continue')
  slow.write(input.slice(0, 5))
  const began = performance.now()
  for (const name of ['SIGINT', 'SIGINT', 'SIGTERM', 'SIGTERM'] as const) {
    f.app.signal(name)
    await delay(100)
  }
  f.receiver.release()
  slow.end(input.slice(5))
  const [response] = await reply
  assert.ok(response instanceof IncomingMessage)
  response.resume()
  assert.equal(response.statusCode, 401)
  await f.app.stop()
  // An idle connection alone would hold the server for six seconds.
  assert.ok(performance.now() - began < 5000)
  assert.equal(f.app.logs.match(/Stopping\./g)?.length, 1)
  await f.app.start(f.accounts)
  assert.partialDeepStrictEqual(await f.wait(run, 'succeeded'), { attempts: 1 })
  assert.equal(f.receiver.attempts.length, 1)
})
