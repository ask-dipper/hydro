import assert from 'node:assert/strict'
import { test } from 'node:test'
import { builds, dayRange } from './support/builds.ts'
import { field, id, until } from './support/flow.ts'
import { order } from './support/shopify.ts'

test('SIGKILL inside publication leaves no half-visible rows, re-reads once and does not repeat a commit', async (t) => {
  const f = await builds()
  t.after(f.close)
  const { app, shop } = f
  const range = dayRange(1)
  shop.orders.push(order(1, range.start, '100'))
  const first = await f.start(range)
  await f.wait(first, 'succeeded')
  const before = await f.inspect()
  shop.orders.push(order(2, range.start, '20'))
  // Pause AFTER the last row was written, before the successful run can commit.
  // Readers and operators in separate sessions still see the old publication.
  const gate = await app.pool.connect()
  let run: string
  try {
    await gate.query(`
    create function stop_build() returns trigger language plpgsql as $$
    begin perform pg_advisory_xact_lock(982345);return new;end $$;
    create trigger stop_build after insert on publication_order for each statement execute function stop_build();
    select pg_advisory_lock(982345)`)
    run = await f.start(range, 'recover')
    await until(
      async () =>
        (
          await app.pool.query(
            "select 1 from pg_locks where locktype='advisory' and objid=982345 and not granted",
          )
        ).rowCount,
      (n) => n === 1,
    )
    assert.deepEqual(await f.inspect(), before)
    assert.equal((await app.pool.query('select 1 from publication_order')).rowCount, 1)
    await app.stop(true)
  } finally {
    await gate.query('select pg_advisory_unlock_all()')
    gate.release()
  }
  // SQL from an interrupted client cannot finish by itself.
  await app.pool.query('drop trigger stop_build on publication_order')
  assert.equal((await app.pool.query('select 1 from publication')).rowCount, 1)
  await app.start(f.accounts, shop.preload)
  const saved = await f.wait(run, 'succeeded')
  assert.partialDeepStrictEqual(saved, {
    attempts: 2,
    rows: 2,
    replaces: id(before, 'publication'),
  })
  const publication = id(saved, 'publication')
  const state = await f.inspect()
  assert.partialDeepStrictEqual(state, {
    publication,
    days: [{ source: publication, run, rows: 2 }],
  })
  assert.notDeepEqual(field(state, 'days'), field(before, 'days'))
  await f.restart()
  assert.equal(await f.start(range, 'recover'), run)
  assert.deepEqual(await f.inspect(), state)
  assert.equal(shop.attempts.length, 9)
  const sql = await app.pool.query(
    'select count(*)::int as rows,sum(subtotal) as total from publication_order where publication=$1',
    [publication],
  )
  assert.deepEqual(sql.rows, [{ rows: 2, total: '120.0000000000' }])
  assert.equal((await app.pool.query('select 1 from publication where run=$1', [run])).rowCount, 1)
  assert.equal(
    (await app.pool.query("select 1 from audit_event where run=$1 and outcome='published'", [run]))
      .rowCount,
    1,
  )
})

test('a transient database error rolls back the whole candidate and retries under the same run', async (t) => {
  const f = await builds()
  t.after(f.close)
  const { app, shop } = f
  const range = dayRange(1)
  shop.orders.push(order(1, range.start, '97'))
  // A sequence survives rollback. Fail only the first insertion.
  await app.pool.query(`
  create sequence faults;
  create function fail_once() returns trigger language plpgsql as $$
  begin
    if nextval('faults')=1 then raise exception 'private-database-text: %',new.id;end if;
    return new;
  end $$;
  create trigger fail_once before insert on publication_order for each row execute function fail_once()`)
  const run = await f.start(range)
  const result = await f.wait(run, 'succeeded')
  assert.partialDeepStrictEqual(result, { attempts: 2, rows: 1, replaces: null })
  assert.deepEqual((await app.pool.query('select run,sequence,orders from publication')).rows, [
    { run, sequence: 1, orders: 1 },
  ])
  assert.equal(shop.attempts.length, 6)
  assert.doesNotMatch(
    app.logs + JSON.stringify([result, await f.get('maya', 'audit.list', { run })]),
    /gid:\/\/shopify|private-database-text/,
  )
})

test('a lost page restarts the whole read; cancellation prevents any more pages or publications', async (t) => {
  const f = await builds()
  t.after(f.close)
  const range = dayRange(1)
  f.shop.orders.push(order(1, range.start, '10'), order(2, range.start, '15'))
  f.shop.pageSize = 1
  const interrupted = await f.pause(range, 2)
  await f.app.stop(true)
  f.shop.release()
  assert.equal((await f.app.pool.query('select 1 from publication')).rowCount, 0)
  await f.app.start(f.accounts, f.shop.preload)
  assert.partialDeepStrictEqual(await f.wait(interrupted, 'succeeded'), { attempts: 2, rows: 2 })
  const snapshot = await f.inspect()
  assert.deepEqual(
    f.shop.attempts.map((a) => a.after !== null),
    [false, false, true, false, false, true, false, true],
  )
  const next = await f.pause(range)
  const count = f.shop.attempts.length
  assert.deepEqual(await f.get('maya', 'run.cancel', { run: next }), { run: next })
  f.shop.release()
  assert.partialDeepStrictEqual(await f.wait(next, 'canceled'), {
    publication: null,
    cancel_requested: true,
  })
  assert.equal(f.shop.attempts.length, count)
  assert.deepEqual(await f.inspect(), snapshot)
})
