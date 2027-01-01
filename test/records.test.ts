import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dated } from '../packages/work/test/editable-fixture.ts'
import { propose, publish, sign } from './support/changes.ts'
import { direct, field, id, until } from './support/flow.ts'
import { refused, result, success } from './support/headless.ts'
import { enroll } from './support/mcp.ts'
import { book, dataset, fields, recordOps } from './support/records.ts'

test('a save is one transaction: protect a contested column and keep independent edits across restart', async (t) => {
  const f = await book()
  t.after(f.close)
  const { write } = f
  assert.deepEqual(await f.get('maya', 'record.describe', { dataset }), {
    revision: f.revision,
    definition: f.files.notes,
  })
  const one = await f.create('new')
  assert.equal(await f.create('new'), one)
  const two = await f.create()
  assert.notEqual(one, two)
  const current = await f.current(one, 'sam')
  assert.partialDeepStrictEqual(current, {
    record: one,
    version: 1,
    values: { ...fields, note_id: one, state: 'open', check: 'no' },
    changed_by: 'person/maya',
    decided: false,
  })
  const score = f.edit(one, 1, { score: 15 })
  const title = f.edit(one, 1, { title: 'Second draft' })
  const updates = await Promise.all([
    f.get('maya', 'record.update', score),
    f.get('sam', 'record.update', title),
  ])
  assert.deepEqual(
    new Set(updates),
    new Set([
      { saved: [{ record: one, version: 2, merged: false, reset: [] }] },
      { saved: [{ record: one, version: 3, merged: true, reset: [] }] },
    ]),
  )
  const before = await f.current(one)
  assert.partialDeepStrictEqual(before, {
    version: 3,
    values: { score: 15, title: 'Second draft' },
  })
  const stale = f.edit(one, 1, { score: 20 })
  refused(await f.call('sam', 'record.update', stale), 'stale')
  const batch = { ...write, edits: [...f.edit(two, 1, { score: 25 }).edits, ...stale.edits] }
  refused(await f.call('sam', 'record.update', batch), 'stale')
  assert.partialDeepStrictEqual(await f.current(two), { version: 1, values: { score: 10 } })
  const both = {
    ...write,
    edits: [...f.edit(two, 1, { score: 25 }).edits, ...f.edit(one, 3, { score: 20 }).edits],
  }
  const reply = await f.get('sam', 'record.update', both, 'both')
  assert.deepEqual(reply, {
    saved: [
      { record: two, version: 2, merged: false, reset: [] },
      { record: one, version: 4, merged: false, reset: [] },
    ],
  })
  await f.restart()
  assert.deepEqual(await f.get('sam', 'record.update', both, 'both'), reply)
  const last = await f.current(one)
  assert.partialDeepStrictEqual(last, {
    version: 4,
    values: { score: 20, title: 'Second draft' },
    changed_by: 'person/sam',
  })
  assert.deepEqual(await f.current(one, 'sam'), last)
  const noOp = await f.get('maya', 'record.update', f.edit(one, 4, { score: 20 }))
  assert.partialDeepStrictEqual(noOp, { saved: [{ version: 4 }] })
  const history = await f.get('maya', 'record.history', { dataset, record: one })
  assert.ok(Array.isArray(history))
  assert.equal(history.length, 4)
  assert.deepEqual(history[0], last)
  assert.deepEqual(history[1], before)
  assert.deepEqual(history[3], current)
  assert.deepEqual(
    await f.get('maya', 'record.history', { dataset, record: one, before: 3, limit: 1 }),
    [history[2]],
  )
  const find = (score: number) => f.get('maya', 'record.search', { dataset, match: { score } })
  assert.deepEqual(await find(15), { revision: f.revision, records: [] })
  assert.deepEqual(await find(20), { revision: f.revision, records: [last] })
  const [first, second] = [one, two].sort()
  assert.partialDeepStrictEqual(
    await f.get('sam', 'record.search', { dataset, after: first, limit: 1 }),
    { records: [{ record: second }] },
  )
  const races = await Promise.all([
    f.call('maya', 'record.update', f.edit(two, 2, { score: 1 })),
    f.call('sam', 'record.update', f.edit(two, 2, { score: 2 })),
  ])
  assert.equal(races.filter((r) => r.code === 0).length, 1)
  for (const r of races) if (r.code) refused(r, 'stale')
  const winning = await f.current(two)
  assert.partialDeepStrictEqual(winning, {
    version: 3,
    values: { score: races[0]?.code === 0 ? 1 : 2 },
    changed_by: races[0]?.code === 0 ? 'person/maya' : 'person/sam',
  })
})

test('a decision binds a whole record, cannot merge or be delegated, and does not survive a new edit', async (t) => {
  const f = await book()
  t.after(f.close)
  const record = await f.create()
  const input = f.decision(record, 1)
  const bad = f.edit(record, 1, { state: 'ready' })
  refused(await f.call('maya', 'record.update', bad), 'forbidden')
  refused(
    await f.call('sam', 'record.create', { ...f.write, fields: { ...fields, state: 'ready' } }),
    'forbidden',
  )
  refused(
    await f.call('sam', 'record.decide', input, undefined, 'not-the-password'),
    'presence_failed',
  )
  const api = await direct(f, 'sam')
  const challenge = field(await api('operations/record.decide', input), 'challenge')
  const held = { nonce: id(challenge, 'nonce'), password: f.users.sam.password }
  assert.partialDeepStrictEqual(
    await api('decisions/record.decide', {
      ...held,
      input: { ...input, fields: { state: 'ready', score: 99 } },
    }),
    { ok: false, code: 'presence_failed' },
  )
  const proof = await sign(f, 'sam', 'record.decide', input, 'sign')
  const ack = result(proof)
  assert.deepEqual(ack, { record, version: 2, merged: false, reset: [] })
  assert.match(proof.stderr, /Private draft/)
  assert.match(proof.stderr, /"state":"ready"/)
  assert.partialDeepStrictEqual(await api('decisions/record.decide', { ...held, input }), {
    ok: false,
    code: 'stale',
  })
  const read = await f.current(record)
  assert.partialDeepStrictEqual(read, {
    version: 2,
    decided: true,
    changed_by: 'person/sam',
    values: { state: 'ready', score: 10 },
  })
  refused(await f.call('maya', 'record.update', f.edit(record, 1, { score: 45 })), 'stale')
  const { outside, grant, assertPrivate } = await enroll(f, recordOps, '2026', [])
  t.after(() => outside.close())
  assert.ok(!(await outside.listTools()).some((t) => t.name === 'record_decide'))
  const ask = (data: Record<string, unknown>) => outside.callTool('record_update', data)
  const forged = await ask({ ...f.edit(record, 2, { state: 'closed' }), request_key: 'mark' })
  assert.partialDeepStrictEqual(forged, { ok: false, value: { code: 'forbidden' } })
  const change = { ...f.edit(record, 2, { score: 45 }), request_key: 'score' }
  const answer = await ask(change)
  assert.ok(answer.ok)
  assert.deepEqual(field(answer.value, 'result'), {
    saved: [{ record, version: 3, merged: false, reset: ['state'] }],
  })
  assert.deepEqual(result(await sign(f, 'sam', 'record.decide', input, 'sign')), ack)
  const fromAgent = await f.current(record)
  assert.partialDeepStrictEqual(fromAgent, {
    changed_by: 'agent/helper',
    represented: 'person/maya',
    grant_id: grant,
    version: 3,
    trace: id(answer.value, 'trace'),
    decided: false,
    values: { state: 'open', score: 45 },
  })
  refused(await sign(f, 'sam', 'record.decide', input), 'stale')
  refused(await f.call('maya', 'record.update', f.edit(record, 2, { title: 'Retry' })), 'stale')
  await assertPrivate()
  await f.login('admin')
  const audit = await f.get('admin', 'audit.list', { trace: id(fromAgent, 'trace') })
  assert.partialDeepStrictEqual(audit, [
    { target: 'dataset/notes', actor: 'agent/helper', represented: 'person/maya', grant_id: grant },
  ])
  const artifacts = await f.app.pool.query('select * from receipt')
  assert.doesNotMatch(
    JSON.stringify([audit, artifacts.rows, f.app.logs]),
    /Private draft|score":45|not-the-password/,
  )
  const policy = {
    kind: 'policy',
    name: 'restrict',
    hide: ['dataset/notes.score'],
    except: ['group/admins'],
  }
  await publish(f, { put: [policy] })
  for (const op of ['record.get', 'record.history'])
    refused(await f.call('maya', op, { record, dataset }), 'forbidden')
  refused(await f.call('sam', 'record.search', { dataset }), 'forbidden')
  refused(await sign(f, 'sam', 'record.decide', input, 'sign'), 'forbidden')
  assert.equal((await ask(change)).ok, false)
  assert.deepEqual(await f.current(record, 'admin'), fromAgent)
})

test('restoring ordinary fields is a new attributed save, not a return to old decisions or old authority', async (t) => {
  const f = await book()
  t.after(f.close)
  await f.login('admin')
  const record = await f.create()
  const history = () => f.get('admin', 'record.history', { dataset, record })
  const restore = (base: number, from: number) => ({ ...f.write, record, base, from })
  const decide = (base: number, fields: Record<string, string | number>) =>
    sign(f, 'sam', 'record.decide', { ...f.decision(record, base), fields })
  result(await decide(1, { state: 'ready' }))
  const initial = await f.current(record)
  refused(await f.call('maya', 'record.restore', restore(2, 1)), 'unchanged')
  assert.deepEqual(await f.current(record), initial)
  result(await decide(2, { state: 'closed', check: 'yes', title: 'Revised', score: 45 }))
  const current = await f.current(record)
  assert.partialDeepStrictEqual(current, { version: 3, decided: true })
  const input = restore(3, 2)
  refused(
    await f.call('maya', 'record.restore', { ...input, fields: { state: 'ready' } }),
    'invalid_input',
  )
  refused(await f.call('maya', 'record.restore', restore(2, 1)), 'stale')
  refused(await f.call('maya', 'record.restore', restore(3, 3)), 'invalid_input')
  const request = { ...input, request_key: 'back' }
  for (const op of ['record.get', 'record.update', 'record.history']) {
    const tools = recordOps.filter((x) => x !== op)
    const { outside } = await enroll(f, tools, '2026', [])
    try {
      const denied = await outside.callTool('record_restore', request)
      assert.partialDeepStrictEqual(denied, { ok: false, value: { code: 'forbidden' } })
    } finally {
      await outside.close()
    }
  }
  assert.deepEqual(await f.current(record), current)
  const { outside, grant, assertPrivate } = await enroll(f, recordOps, '2026', [])
  t.after(() => outside.close())
  const answer = await outside.callTool('record_restore', request)
  assert.ok(answer.ok)
  const trace = id(answer.value, 'trace')
  const receipt = field(answer.value, 'result')
  assert.deepEqual(receipt, {
    record,
    version: 4,
    restored_from: 2,
    reset: ['check', 'state'],
    merged: false,
  })
  const restored = await f.current(record)
  assert.ok(restored && typeof restored === 'object')
  assert.partialDeepStrictEqual(restored, {
    version: 4,
    values: { ...fields, state: 'open', check: 'no', note_id: record },
    decided: false,
    changed: { state: 4, check: 4, title: 4, score: 4, area: 1, note_id: 1 },
    trace,
    changed_by: 'agent/helper',
    represented: 'person/maya',
    grant_id: grant,
  })
  const entries = await history()
  assert.ok(Array.isArray(entries))
  assert.equal(entries.length, 4)
  assert.deepEqual(entries.slice(0, 3), [{ ...restored, restored_from: 2 }, current, initial])
  const again = await outside.callTool('record_restore', request)
  assert.ok(again.ok)
  assert.deepEqual(field(again.value, 'result'), receipt)
  const audit = await f.get('admin', 'audit.list', { trace })
  assert.partialDeepStrictEqual(audit, [
    {
      operation: 'record.restore',
      outcome: 'ok',
      target: 'dataset/notes',
      actor: 'agent/helper',
      grant_id: grant,
    },
  ])
  assert.doesNotMatch(
    JSON.stringify([answer, audit, f.app.logs]),
    /Private draft|Revised|score":45/,
  )
  await assertPrivate()
  const previous = restore(4, 3)
  const reply = await f.get('maya', 'record.restore', previous, 'restore')
  assert.deepEqual(reply, { record, version: 5, restored_from: 3, reset: [], merged: false })
  await f.restart()
  assert.deepEqual(await f.get('maya', 'record.restore', previous, 'restore'), reply)
  const latest = await f.current(record)
  assert.partialDeepStrictEqual(latest, {
    version: 5,
    changed_by: 'person/maya',
    decided: false,
    values: { title: 'Revised', score: 45, state: 'open', check: 'no' },
  })
  // A restore cannot stand in for permission to edit or read history,
  // even if both the source and current versions are already known.
  const { editors } = f.files
  const group = (who: string, without: string) => ({
    ...editors,
    name: who + '_limited',
    members: ['person/' + who],
    allows: [{ may: recordOps.filter((op) => op !== without), on: ['dataset/notes'] }],
  })
  const revision = await publish(f, {
    remove: ['group/editors'],
    put: [group('maya', 'record.update'), group('sam', 'record.history')],
  })
  for (const actor of ['maya', 'sam'] as const) {
    refused(await f.call(actor, 'record.restore', { ...restore(5, 1), revision }), 'forbidden')
  }
  refused(await f.call('maya', 'record.restore', previous, 'restore'), 'forbidden')
  const limited = {
    kind: 'policy',
    name: 'restrict',
    hide: ['dataset/notes.score'],
    except: ['group/admins'],
  }
  await publish(f, { put: [editors, limited] })
  refused(await f.call('maya', 'record.restore', previous, 'restore'), 'forbidden')
  assert.deepEqual(await f.current(record, 'admin'), latest)
  assert.equal(f.receiver.attempts.length, 0)
})

test('a restore waiting behind a different field edit must re-read its base after upgrade', async (t) => {
  const f = await book()
  t.after(f.close)
  const record = await f.create()
  await f.get('maya', 'record.update', f.edit(record, 1, { title: 'Edited' }))
  const history = () => f.get('sam', 'record.history', { dataset, record })
  const before = await history()
  assert.ok(Array.isArray(before))
  assert.equal(before.length, 2)
  // An earlier installation had no restoration column or provenance to backfill.
  const { pool } = f.app
  await pool.query('alter table record_version drop column restored_from')
  await f.restart()
  assert.deepEqual(await history(), before)

  const input = { ...f.write, record, from: 1, base: 2 }
  const barrier = await pool.connect()
  // Hold Sam's insert after he has checked version 2. Maya can still read
  // that version. Make sure she is queued behind Sam before letting him save.
  const paused = (both: boolean) =>
    until(
      async () =>
        (
          await barrier.query(
            `
      select distinct w.pid from pg_locks w
      where not w.granted and pg_backend_pid()=any(pg_blocking_pids(w.pid))
      and (not $1::boolean or exists(select from pg_locks u
        where not u.granted and w.pid=any(pg_blocking_pids(u.pid))))`,
            [both],
          )
        ).rowCount,
      (n) => n === 1,
    )
  let edit, restore
  try {
    await barrier.query('begin; lock table record_version in share mode')
    edit = f.call('sam', 'record.update', f.edit(record, 2, { score: 35 }))
    await paused(false)
    restore = f.call('maya', 'record.restore', input)
    await paused(true)
  } finally {
    await barrier.query('rollback')
    barrier.release()
  }
  assert.deepEqual(result(await edit), {
    saved: [{ record, version: 3, merged: false, reset: [] }],
  })
  refused(await restore, 'stale')
  const latest = await f.current(record)
  assert.partialDeepStrictEqual(latest, {
    version: 3,
    values: { score: 35, title: 'Edited' },
    changed_by: 'person/sam',
  })
  assert.deepEqual(await history(), [latest, before[0], before[1]])

  assert.deepEqual(await f.get('maya', 'record.restore', { ...input, base: 3 }), {
    record,
    version: 4,
    merged: false,
    reset: [],
    restored_from: 1,
  })
  await f.restart()
  const current = await f.current(record)
  assert.ok(current && typeof current === 'object')
  assert.partialDeepStrictEqual(current, { version: 4, values: fields, changed_by: 'person/maya' })
  assert.deepEqual(await history(), [
    { ...current, restored_from: 1 },
    latest,
    before[0],
    before[1],
  ])
})

test('the first save pins the shape against an older proposal, and policy and size limits fail closed', async (t) => {
  const f = await book()
  t.after(f.close)
  await f.login('admin')
  const remove = ['dataset/notes']
  const old = await propose(f, { remove })
  const record = await f.create()
  refused(await sign(f, 'admin', 'change.publish', { change: old }), 'blocked')
  refused(await f.call('admin', 'change.propose', { base: f.revision, remove }), 'blocked')
  const { notes } = f.files
  const altered = {
    ...notes,
    columns: { ...notes.columns, score: { ...notes.columns.score, max: 110 } },
  }
  refused(await f.call('admin', 'change.propose', { base: f.revision, put: [altered] }), 'blocked')
  for (const fields of [
    { score: 101 },
    { score: 2.1 },
    { area: 'other' },
    { note_id: record },
    { title: ' ' },
    { extra: 'x' },
  ])
    refused(await f.call('sam', 'record.update', f.edit(record, 1, fields)), 'invalid_input')
  const blocked = {
    kind: 'policy',
    name: 'rule',
    applies_to: ['record.update'],
    on: ['dataset/notes'],
    rule: { require_approval: 'group/finance' },
  }
  const revision = await publish(f, { put: [blocked] })
  refused(
    await f.call('sam', 'record.update', { ...f.edit(record, 1, { score: 99 }), revision }),
    'blocked',
  )
  refused(await sign(f, 'sam', 'record.decide', { ...f.decision(record, 1), revision }), 'blocked')
  refused(await f.call('maya', 'record.create', { ...f.write, fields }), 'stale')
  // Reach the real cap without creating another 999 records.
  await f.app.pool.query("update record_scope set writes=1000 where dataset='notes'")
  refused(await f.call('maya', 'record.create', { revision, dataset, fields }), 'record_limit')
  const search = await f.get('sam', 'record.search', { dataset })
  assert.deepEqual(field(search, 'records'), [await f.current(record)])
  assert.partialDeepStrictEqual(await f.current(record), {
    version: 1,
    values: { score: 10, state: 'open' },
  })
  assert.equal(f.receiver.attempts.length, 0)
  const status = success(await f.call('admin', 'status'))
  assert.partialDeepStrictEqual(status, { result: { warehouse: 'not_configured' } })
})

test('a date column takes only a real day, finds it exactly and returns a decision when it moves', async (t) => {
  const f = await book()
  t.after(f.close)
  await f.login('admin')
  const revision = await publish(f, { put: [dated()] })
  const write = { dataset, revision }
  const day = '2026-03-08'
  const draft = { ...fields, due: day }
  for (const due of ['someday', '2026-02-30', '2026-03-08T00:00:00Z'])
    refused(
      await f.call('maya', 'record.create', { ...write, fields: { ...draft, due } }),
      'invalid_input',
    )
  refused(await f.call('maya', 'record.create', { ...write, fields }), 'invalid_input')
  const record = id(await f.get('maya', 'record.create', { ...write, fields: draft }), 'record')
  const edit = (base: number, changes: Record<string, string | number>) => ({
    ...write,
    edits: [{ record, base, fields: changes }],
  })
  const find = async (due: string) =>
    field(await f.get('sam', 'record.search', { dataset, match: { due } }), 'records')
  assert.deepEqual(await find(day), [await f.current(record)])
  assert.deepEqual(await find('2026-03-09'), [])
  refused(
    await f.call('sam', 'record.search', { dataset, match: { due: 'someday' } }),
    'invalid_input',
  )
  const decision = { ...write, record, base: 1, fields: { state: 'ready' } }
  const signed = await sign(f, 'sam', 'record.decide', decision)
  assert.partialDeepStrictEqual(result(signed), { version: 2 })
  assert.match(signed.stderr, /"due":"2026-03-08"/)
  refused(await f.call('maya', 'record.update', edit(2, { due: '2026-04-31' })), 'invalid_input')
  assert.deepEqual(await f.get('maya', 'record.update', edit(2, { due: '2026-03-09' })), {
    saved: [{ record, version: 3, merged: false, reset: ['state'] }],
  })
  refused(await f.call('sam', 'record.update', edit(2, { due: '2026-03-10' })), 'stale')
  assert.deepEqual(await find(day), [])
  assert.deepEqual(await find('2026-03-09'), [await f.current(record)])
})
