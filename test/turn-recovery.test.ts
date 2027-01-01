import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chat, list, submit, tool } from './support/chat.ts'
import { field, id, until } from './support/flow.ts'
import { request } from './support/workspace.ts'

// Fault gates live only in the disposable database. Block the application
// between dispatch and saving its result, then separately block the engine
// after the tool commits. A killed client's in-flight statement might finish
// in Postgres, so abort that statement even after the process is dead.
test('turn recovery: kill during generation, before tool commit, after tool commit and in each wait', async (t) => {
  const f = await chat()
  t.after(f.close)
  const { app, model } = f
  const tx = await app.pool.connect()
  const wait = async (gate: number) =>
    until(
      async () =>
        (
          await app.pool.query(
            `select 1 from pg_locks where locktype='advisory' and classid=48 and objid=$1
   and database=(select oid from pg_database where datname=current_database()) and not granted`,
            [gate],
          )
        ).rowCount,
      (n) => n === 1,
    )
  const unlock = (gate: number) => tx.query('select pg_advisory_unlock(48,$1)', [gate])
  const original = 'Initial request, not the final one.'
  const correction = 'Please request only $41 for 1042.'
  try {
    await tx.query(`select pg_advisory_lock(48,1),pg_advisory_lock(48,2),pg_advisory_lock(48,3);
    create function pause_tool() returns trigger language plpgsql as $$
    declare gate int;
    begin
      if tg_table_name='conversation_message' then
        if new.kind<>'tool' or new.run is null then return new; end if;
        gate:=2;
      else
        if new.workflow_uuid not like 'turn-%' or new.function_name<>'advance' then return new; end if;
        select case when outcome='ok' then 3 else 1 end into gate from conversation_tool where tool='run_start';
      end if;
      if gate is not null and not pg_try_advisory_xact_lock(48,gate) then
        perform pg_advisory_xact_lock(48,gate);
        raise exception 'deliberate interruption';
      end if;
      return new;
    end $$;
    create trigger before_tool before insert on conversation_message for each row execute function pause_tool();
    create trigger before_save before insert on dbos.operation_outputs for each row execute function pause_tool();`)
    model.next({ ...submit(9000), text: 'This text will not survive.', hold: true })
    const ref = await f.start(original, 'one')
    const { turn, conversation } = ref
    const partial = await f.streaming(conversation)
    assert.ok(id(partial, 'partial').startsWith('This text'))
    await app.stop(true)
    model.next({ ...submit(8000), text: 'A new partial reply.', hold: true })
    await app.start(f.accounts, model.preload)
    await until(
      () => f.view(conversation),
      (v) => id(v, 'partial').startsWith('A new'),
    )
    assert.deepEqual(model.requests[1], model.requests[0])
    model.next(submit(4100))
    const send = () =>
      f.get('maya', 'conversation.message', { conversation, message: correction }, 'edit')
    assert.deepEqual(await send(), ref)
    model.release()
    await wait(1)
    assert.equal(
      (await app.pool.query('select 1 from conversation_tool where outcome is null')).rowCount,
      1,
    )
    assert.equal((await app.pool.query('select 1 from run')).rowCount, 0)
    await app.stop(true)
    await unlock(1)
    await app.start(f.accounts, model.preload)
    await wait(2)
    assert.equal((await app.pool.query('select 1 from run')).rowCount, 0)
    assert.deepEqual(await f.inbox('maya'), [])
    await app.stop(true)
    await unlock(2)
    await app.start(f.accounts, model.preload)
    await wait(3)
    const { rows } = await app.pool.query<{ run: string }>(
      "select run from conversation_tool where outcome='ok'",
    )
    const run = id(rows[0])
    const before = await f.pending(run, 'maya')
    assert.equal((await app.pool.query('select 1 from run')).rowCount, 1)
    await app.stop(true)
    await unlock(3)
    await app.start(f.accounts, model.preload)
    assert.deepEqual(await send(), ref)
    assert.deepEqual(await f.start(original, 'one'), ref)
    const waiting = await f.waitFor(conversation, 'waiting')
    assert.deepEqual(list(waiting, 'waiting'), [run])
    await f.restart()
    assert.deepEqual(await f.inbox('maya'), [before])
    assert.deepEqual(f.receiver.attempts, [])
    await f.decide(before, 'maya')
    const approval = await f.pending(run)
    await f.restart()
    assert.deepEqual(await f.inbox(), [approval])
    assert.equal(model.requests.length, 3)
    assert.ok(JSON.stringify(model.requests[2]).includes(correction))
    assert.partialDeepStrictEqual(approval, { intent: request(4100) })
    model.next({ text: 'Inspecting.', calls: [tool('run_show', { run })] })
    model.next({ text: 'Finished.' })
    await f.decide(approval)
    const final = await f.waitFor(conversation, 'answered')
    const trace = await f.get('maya', 'turn.trace', { turn })
    assert.equal(list(trace, 'calls').length, 5)
    assert.partialDeepStrictEqual(list(trace, 'calls')[0], {
      state: 'interrupted',
      input_tokens: null,
      estimated_usd: null,
    })
    assert.deepEqual(
      list(trace, 'tools').map((e) => id(e, 'tool')),
      ['run_start', 'run_show'],
    )
    assert.equal(JSON.stringify(final).split(correction).length, 2)
    for (const stale of ['This text', 'A new partial'])
      assert.ok(!JSON.stringify(final).includes(stale))
    const completed = list(final, 'events').filter(
      (e) =>
        field(e, 'kind') === 'tool' && id(e, 'text') === 'run_start completed' && id(e) === run,
    )
    assert.equal(completed.length, 1)
    assert.equal((await app.pool.query('select 1 from run')).rowCount, 1)
    assert.equal((await app.pool.query('select 1 from decision')).rowCount, 2)
    assert.equal(
      (await app.pool.query("select 1 from receipt where operation='run.start'")).rowCount,
      1,
    )
    assert.deepEqual(
      f.receiver.accepted.map((r) => r.body),
      [request(4100).input],
    )
  } finally {
    tx.release(true)
  }
})
