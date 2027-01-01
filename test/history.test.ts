import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { transaction, currentWorkspace, type Operation } from '../packages/kernel/src/index.ts'
import { show } from '../packages/work/src/requests.ts'
import { action } from '../packages/work/src/settlement.ts'
import { sign } from './support/changes.ts'
import { withInput } from './support/input.ts'
import { field, fixture, id, until } from './support/flow.ts'
import { refused, result, success } from './support/headless.ts'
import { request } from './support/workspace.ts'

function list(raw: unknown): unknown[] {
  assert.ok(Array.isArray(raw))
  return raw
}
function matching(items: unknown[], op: string, outcome: string) {
  const item = items.find((e) => field(e, 'operation') === op && field(e, 'outcome') === outcome)
  assert.ok(item, op + ':' + outcome + ' missing')
  return item
}

test('a requester follows the decision, both sends, receiver result and retry across restart', async (t) => {
  const f = await fixture()
  t.after(f.close)
  const { app, receiver } = f
  await f.login('leo')
  await f.login('admin')
  const status = await f.get('maya', 'status')
  assert.partialDeepStrictEqual(status, {
    server: 'ready',
    database: 'ready',
    worker: true,
    workspace: f.revision,
    warehouse: 'not_configured',
  })
  const marker = 'private-order-id-839265'
  const input = request(1212, marker)
  const reply = await f.call('maya', 'run.start', input, 'client-repeat')
  const run = id(result(reply))
  const original = id(success(reply), 'trace')
  const decision = await f.pending(run)
  await f.restart()
  receiver.next('drop')
  await f.decide(decision)
  const done = await f.wait(run, 'succeeded')
  assert.equal(receiver.attempts.length, 2)
  assert.equal(receiver.accepted.length, 1)
  assert.equal(field(done, 'outside_id'), receiver.accepted[0]?.id)
  assert.deepEqual(await f.get('maya', 'run.start', input, 'client-repeat'), { run })
  const own = await f.get('maya', 'run.list')
  assert.partialDeepStrictEqual(own, [
    { owner: 'maya', run, state: 'succeeded', action: 'happened' },
  ])
  assert.deepEqual(await f.get('leo', 'run.list'), [])
  for (const op of ['trace', 'audit.list', 'run.show'])
    refused(await f.call('leo', op, { run }), 'forbidden')
  refused(await f.call('leo', 'audit.list', { trace: original }), 'forbidden')
  const history = () => f.get('maya', 'audit.list', { run })
  const events = list(await history())
  const first = matching(events, 'run.start', 'ok')
  assert.partialDeepStrictEqual(first, {
    trace: original,
    actor: 'person/maya',
    revision: f.revision,
  })
  assert.equal(field(matching(events, 'run.start', 'repeated'), 'repeat_of'), original)
  assert.partialDeepStrictEqual(matching(events, 'approval.decide', 'ok'), {
    actor: 'person/sam',
    target: 'approval/' + id(field(decision, 'request'), 'id'),
  })
  const send = matching(events, 'test.refund', 'sending')
  const retry = matching(events, 'test.refund', 'retrying')
  assert.notEqual(field(send, 'trace'), field(retry, 'trace'))
  assert.equal(field(matching(events, 'test.refund', 'interrupted'), 'trace'), field(send, 'trace'))
  assert.equal(field(matching(events, 'test.refund', 'happened'), 'trace'), field(retry, 'trace'))
  const timings = () => app.cli('maya', ['trace', 'run/' + run]).then((r) => list(result(r)))
  const trace = await until(timings, (items) =>
    items.some((e) => field(e, 'trace') === field(retry, 'trace')),
  )
  for (const [event, attempt] of [
    [send, 1],
    [retry, 2],
  ] as const) {
    const summary = trace.find((d) => field(d, 'trace') === field(event, 'trace'))
    assert.partialDeepStrictEqual(summary, { attempt, operation: 'run.advance' })
    assert.equal(typeof field(summary, 'duration_ms'), 'number')
  }
  const global = list(await f.get('admin', 'audit.list', { trace: original }))
  assert.deepEqual(global, [first])
  assert.equal(
    list(await f.get('admin', 'audit.list', { before: id(first, 'id'), limit: 1 })).length,
    1,
  )
  for (const sensitive of [
    marker,
    receiver.token,
    f.users.sam.password,
    'amount_cents',
    'client-repeat',
  ]) {
    assert.ok(!(JSON.stringify([own, events, trace, global]) + app.logs).includes(sensitive))
  }
  await app.pool.query('truncate diagnostic')
  assert.ok(!(await timings()).some((span) => field(span, 'trace') === original))
  assert.deepEqual(
    matching(list(await history()), 'test.refund', 'happened'),
    matching(events, 'test.refund', 'happened'),
  )
})

test('failure at the receiver is distinguishable from missing diagnostics', async (t) => {
  const f = await fixture(false)
  t.after(f.close)
  f.receiver.next('refuse')
  const run = id(await f.get('maya', 'run.start', request()))
  await f.decide(await f.pending(run))
  await f.wait(run, 'failed')
  const event = matching(
    list(await f.get('maya', 'audit.list', { run })),
    'test.refund',
    'did_not_happen',
  )
  const timing = matching(
    list(await f.get('maya', 'trace', { run })),
    'run.advance',
    'did_not_happen',
  )
  assert.equal(field(timing, 'trace'), field(event, 'trace'))
  assert.equal(f.receiver.accepted.length, 0)
  await f.app.pool.query(`create function drop_timing() returns trigger language plpgsql
    as $$ begin raise exception 'no diagnostics';end $$;
    create trigger no_time before insert on diagnostic for each row execute function drop_timing()`)
  await f.show(run)
  await until(
    () => f.get('maya', 'status'),
    (r) => Number(field(r, 'dropped_diagnostics')) > 0,
  )
  matching(list(await f.get('maya', 'audit.list', { run })), 'run.show', 'ok')
})

// Hold a read between the initial lookup and the history query. Let the
// real CLI change the run, or reach the lock that keeps the read coherent.
test('a read straddling an answer or a settlement never splices two versions of a run', async (t) => {
  const f = await fixture(false, withInput())
  t.after(f.close)
  await f.login('leo')
  const run = id(await f.get('maya', 'run.start', request()))
  const form = await f.pending(run, 'leo')
  const across = async (
    op: Operation,
    person: 'maya' | 'sam',
    write: () => ReturnType<typeof sign>,
  ) => {
    const after = op === show ? 'decision' : 'settlement'
    const { before, change } = await transaction(f.app.pool, async (tx) => {
      const workspace = await currentWorkspace(tx)
      const read = await op.prepare({ person, workspace, tx, trace: randomUUID() }, { run })
      const change = write()
      await until(
        async () =>
          (
            await tx.query(
              `
    select 1 where exists(select from ${after} where run=$1)
      or exists(select from pg_locks where not granted and pg_backend_pid()=any(pg_blocking_pids(pid)))`,
              [run],
            )
          ).rowCount,
        (n) => n === 1,
      )
      return { before: await read.execute(), change }
    })
    assert.deepEqual(result(await change), { run })
    return before
  }
  const before = await across(show, 'maya', () =>
    sign(f, 'leo', 'input.answer', {
      id: id(field(form, 'request'), 'id'),
      answer: { destination: 'bay four' },
    }),
  )
  const question = await f.pending(run)
  assert.partialDeepStrictEqual(await f.show(run), {
    reason: 'approval',
    information: { state: 'answered' },
    decisions: [{ state: 'pending' }],
  })
  f.receiver.next('fail')
  await f.decide(question)
  await f.wait(run, 'needs_review')
  const missing = await across(action, 'sam', () =>
    sign(f, 'sam', 'action.settle', {
      run,
      outcome: 'did_not_happen',
      evidence: 'test/receipt/absent',
    }),
  )
  const resolved = await f.get('sam', 'action.show', { run })
  assert.partialDeepStrictEqual(resolved, {
    action: 'did_not_happen',
    settlement: { responder: 'sam', outcome: 'did_not_happen' },
  })
  assert.equal(f.receiver.attempts.length, 1)
  assert.equal(f.receiver.accepted.length, 0)
  assert.partialDeepStrictEqual(before, { reason: 'input', information: { state: 'pending' } })
  assert.deepEqual(
    {
      decisions: field(before, 'decisions'),
      action: field(missing, 'action'),
      settlement: field(missing, 'settlement'),
    },
    { decisions: [], action: 'unknown', settlement: null },
  )
})
