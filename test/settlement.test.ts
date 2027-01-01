import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, field, id, until } from './support/flow.ts'
import { request } from './support/workspace.ts'
import { sign } from './support/changes.ts'
import { result } from './support/headless.ts'
import { withInput } from './support/input.ts'

test('a simultaneous overlap cannot deadlock the first answer out of existence', async (t) => {
  const f = await fixture(false)
  t.after(f.close)
  const { pool } = f.app
  const first = id(await f.get('maya', 'run.start', request()))
  f.receiver.next('hold')
  await f.decide(await f.pending(first))
  await until(
    async () => f.receiver.accepted.length,
    (n) => n === 1,
  )

  // B has reserved the scope, but not yet written the FK pointing to A. Let A
  // take its own row lock and wait for the scope. B must still be able to refer to A.
  const barrier = await pool.connect()
  const waiting = async () =>
    (
      await pool.query(`select 1 from pg_locks where locktype='advisory'
    and database=(select oid from pg_database where datname=current_database()) and not granted`)
    ).rowCount ?? 0
  let second
  try {
    await barrier.query(`select pg_advisory_lock(527);
      create function pause_hold() returns trigger language plpgsql as $$
        begin perform pg_advisory_xact_lock(527);return new;end $$;
      create trigger pause_overlap before update of held_by on run
      for each row when (new.held_by is not null) execute function pause_hold()`)
    second = id(await f.get('maya', 'run.start', request(2000)))
    await until(waiting, (n) => n >= 1)
    f.receiver.release()
    await until(waiting, (n) => n >= 2)
  } finally {
    await barrier.query('select pg_advisory_unlock(527)')
    barrier.release()
  }
  const done = await until(
    () => f.show(first),
    (r) => field(r, 'state') !== 'running',
  )
  assert.partialDeepStrictEqual(done, {
    state: 'succeeded',
    action: 'happened',
    outside_id: f.receiver.accepted[0]?.id,
  })
  const item = await f.pending(second, 'maya')
  assert.partialDeepStrictEqual(item, {
    request: { kind: 'confirmation' },
    earlier: [{ run: first }],
  })
  assert.equal(f.receiver.attempts.length, 1)
})

test('a transient failure storing a known answer retries the write, not the outside action', async (t) => {
  const f = await fixture(false)
  t.after(f.close)
  await f.app.pool.query(`
    create sequence errors;
    create function transient_error() returns trigger language plpgsql as $$
      begin if nextval('errors')=1 then raise serialization_failure; end if; return new;end $$;
    create trigger fail_once before update on action_record
    for each row when(new.state='happened') execute function transient_error()`)
  const run = id(await f.get('maya', 'run.start', request()))
  await f.decide(await f.pending(run))
  const done = await until(
    () => f.show(run),
    (r) => ['needs_review', 'failed', 'succeeded'].includes(id(r, 'state')),
  )
  assert.partialDeepStrictEqual(done, {
    state: 'succeeded',
    action: 'happened',
    attempts: 1,
    outside_id: f.receiver.accepted[0]?.id,
  })
  assert.equal(f.receiver.attempts.length, 1)
})

test('a refused connection is known not to have sent on the first attempt', async (t) => {
  const f = await fixture(false)
  t.after(f.close)
  const run = id(await f.get('maya', 'run.start', request()))
  await f.receiver.close()
  await f.decide(await f.pending(run))
  const done = await until(
    () => f.show(run),
    (r) => ['needs_review', 'failed', 'succeeded'].includes(id(r, 'state')),
  )
  assert.partialDeepStrictEqual(done, { state: 'failed', action: 'did_not_happen' })
})

test('a duplicate entering the queue during settlement must wait for release', async (t) => {
  const f = await fixture(false)
  t.after(f.close)
  const run = id(await f.get('maya', 'run.start', request()))
  f.receiver.next('fail')
  await f.decide(await f.pending(run))
  await f.wait(run, 'needs_review')

  // Stop the duplicate after admission, before its action row is visible.
  // Wait for settlement to block behind it (or to commit early, a defect).
  const { pool } = f.app
  const barrier = await pool.connect()
  const reached = (count: number) =>
    until(
      async () =>
        (
          await pool.query(
            `
      select 1 where exists(select from settlement) or
        (select count(*) from pg_locks where locktype='advisory' and not granted
          and database=(select oid from pg_database where datname=current_database())) >= $1`,
            [count],
          )
        ).rowCount,
      (n) => n === 1,
    )
  let admission, settlement
  try {
    await barrier.query(`select pg_advisory_lock(528);
      create function pause_admission() returns trigger language plpgsql as $$
        begin perform pg_advisory_xact_lock(528);return new;end $$;
      create trigger pause_admission before insert on action_record
      for each row execute function pause_admission()`)
    admission = f.call('maya', 'run.start', request(1700))
    await reached(1)
    settlement = sign(f, 'sam', 'action.settle', {
      run,
      outcome: 'did_not_happen',
      evidence: 'test/ledger',
    })
    await reached(2)
  } finally {
    await barrier.query('select pg_advisory_unlock(528)')
    barrier.release()
  }
  const other = id(result(await admission))
  assert.deepEqual(result(await settlement), { run })
  const pending = await f.wait(other, 'waiting')
  assert.partialDeepStrictEqual(pending, { reason: 'confirmation', attempts: 0 })
  const release = await f.pending(other, 'maya')
  assert.deepEqual(field(release, 'settled_absent'), [run])
  await f.decide(release, 'maya', 'reject')
  await f.wait(other, 'failed')
  assert.equal(f.receiver.attempts.length, 1)
  assert.equal(f.receiver.accepted.length, 0)
})

test('a manual absence still needs release for duplicates waiting on approval or input', async (t) => {
  const f = await fixture(false, withInput())
  t.after(f.close)
  await f.login('leo')
  const start = async (amount: number) => id(await f.get('maya', 'run.start', request(amount)))
  const answer = async (run: string) => {
    const prompt = await f.pending(run, 'leo')
    const input = { id: id(field(prompt, 'request'), 'id'), answer: { destination: 'dock' } }
    assert.deepEqual(result(await sign(f, 'leo', 'input.answer', input)), { run })
  }
  const first = await start(5000)
  const reviewing = await start(2500)
  const asking = await start(2100)
  await answer(first)
  await answer(reviewing)
  const earlier = await f.pending(reviewing)
  await f.pending(asking, 'leo')
  f.receiver.next('fail')
  await f.decide(await f.pending(first))
  await f.wait(first, 'needs_review')
  for (const run of [reviewing, asking])
    assert.partialDeepStrictEqual(await f.show(run), { held_by: null, state: 'waiting' })
  const finding = { run: first, outcome: 'did_not_happen', evidence: 'demo/checked-ledger' }
  assert.deepEqual(result(await sign(f, 'sam', 'action.settle', finding)), { run: first })
  await f.restart()
  await f.decide(earlier)
  await answer(asking)
  for (const run of [reviewing, asking]) {
    const next = await until(
      () => f.show(run),
      (r) =>
        field(r, 'reason') === 'confirmation' ||
        field(r, 'action') !== 'ready' ||
        (run === asking && field(r, 'reason') === 'approval'),
    )
    assert.partialDeepStrictEqual(next, { state: 'waiting', reason: 'confirmation', attempts: 0 })
    const question = await f.pending(run, 'maya')
    assert.deepEqual(field(question, 'settled_absent'), [first])
    assert.deepEqual(field(question, 'earlier'), [])
    await f.decide(question, 'maya', run === reviewing ? 'approve' : 'reject')
  }
  const review = await f.pending(reviewing)
  assert.deepEqual(field(review, 'settled_absent'), [first])
  assert.notEqual(id(field(earlier, 'request'), 'id'), id(field(review, 'request'), 'id'))
  assert.equal(f.receiver.accepted.length, 0)
  await f.decide(review)
  await f.wait(reviewing, 'succeeded')
  await f.wait(asking, 'failed')
  assert.deepEqual(
    f.receiver.accepted.map((a) => a.body),
    [{ ...request(2500).input, destination: 'dock' }],
  )
})
