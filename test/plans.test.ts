import assert from 'node:assert/strict'
import { test } from 'node:test'
import { field, fixture, id, until } from './support/flow.ts'
import { enroll } from './support/mcp.ts'
import { publish, sign } from './support/changes.ts'
import { datedPlans, exercisePlans, planning } from './support/plans.ts'
import { refused, result } from './support/headless.ts'

test('a test action uses the same marked record in preview, two decisions, delivery and history', async () => {
  const done = await exercisePlans()
  assert.equal(done.version, 4)
  assert.equal(done.accepted, 1)
})

type Plans = Awaited<ReturnType<typeof planning>>
// Pause the delivery channel, not the operation that commits approval. A
// delayed worker should see the same state as a freshly recovered one.
async function delayed(f: Plans, act: () => Promise<void>) {
  const delivery = await f.app.pool.connect()
  try {
    await delivery.query('begin')
    await delivery.query('lock table dbos.notifications in share mode')
    await act()
  } finally {
    await delivery.query('rollback')
    delivery.release()
  }
}

test('follow-up 25: a later edit invalidates even an approved send, including change-back and re-mark', async (t) => {
  const f = await planning(false)
  t.after(f.close)
  const record = await f.create()
  const draft = f.start(record, 1)
  const guidance =
    'This record needs a decision before this action. Review the latest record with record.get. The required person must then make the decision with record.decide.'
  for (const operation of ['run.preview', 'run.start']) {
    const unmarked = await f.call('maya', operation, draft)
    refused(unmarked, 'blocked')
    assert.equal(field(JSON.parse(unmarked.stderr.split('\n').at(-1) ?? ''), 'message'), guidance)
    // Someone who cannot run the action gets no guidance, even if they can read the record.
    const denied = await f.call('sam', operation, draft)
    refused(denied, 'forbidden')
    assert.doesNotMatch(denied.stderr, /record\.decide/)
  }
  const trace = await f.mark(record, 1)
  const request = f.start(record, 2)
  const input = { plan_id: record, title: 'Weekend offer', discount: 45, region: 'west' }
  refused(await f.call('maya', 'run.start', { ...request, input }), 'invalid_input')
  refused(await f.call('maya', 'run.start', { function: request.function, input }), 'blocked')
  refused(await f.call('maya', 'run.preview', draft), 'stale')
  refused(await f.call('maya', 'record.update', f.edit(record, 1, { discount: 45 })), 'stale')
  const run = id(await f.get('maya', 'run.start', request, 'submit'))
  const approval = await f.pending(run)
  assert.partialDeepStrictEqual(approval, {
    intent: { row: { ...request.row, trace }, input: { discount: 15 } },
  })
  const choice = { id: id(field(approval, 'request'), 'id'), choice: 'approve' }
  await delayed(f, async () => {
    assert.deepEqual(result(await sign(f, 'sam', 'approval.decide', choice, 'accept')), { run })
    const edit = (base: number, discount: number) =>
      f.get('sam', 'record.update', f.edit(record, base, { discount }))
    assert.partialDeepStrictEqual(await edit(2, 45), { saved: [{ version: 3, reset: ['status'] }] })
    await edit(3, 15)
    await f.mark(record, 4)
    assert.partialDeepStrictEqual(await f.show(run), {
      state: 'waiting',
      decisions: [{ state: 'approved' }],
      attempts: 0,
    })
  })
  const final = await until(
    () => f.show(run),
    (r) => ['failed', 'succeeded', 'needs_review', 'canceled'].includes(id(r, 'state')),
  )
  assert.equal(f.receiver.attempts.length, 0)
  assert.partialDeepStrictEqual(final, {
    state: 'failed',
    reason: 'stale',
    action: 'did_not_happen',
    attempts: 0,
  })
  // A lost reply still identifies the original run after the edit.
  assert.deepEqual(await f.get('maya', 'run.start', request, 'submit'), { run })
  assert.deepEqual(result(await f.call('sam', 'approval.decide', choice, 'accept')), { run })
  refused(await f.call('maya', 'run.rerun', { run }), 'blocked')
  refused(await f.call('maya', 'run.start', request), 'stale')
  const second = id(await f.get('maya', 'run.start', f.start(record, 5)))
  const next = await f.pending(second)
  await delayed(f, async () => {
    await f.get('sam', 'record.update', f.edit(record, 5, { discount: 45 }))
    assert.deepEqual(await f.inbox(), [])
    refused(
      await sign(f, 'sam', 'approval.decide', {
        id: id(field(next, 'request'), 'id'),
        choice: 'approve',
      }),
      'stale',
    )
  })
  // There is no decision or operator-triggered wake this time.
  assert.partialDeepStrictEqual(await f.wait(second, 'failed'), {
    reason: 'stale',
    decisions: [{ state: 'withdrawn' }],
  })
  assert.equal(f.receiver.attempts.length, 0)

  // The old fields themselves may be restored, but not their old decision or delivery.
  await f.login('admin')
  await f.mark(record, 6)
  const third = id(await f.get('maya', 'run.start', f.start(record, 7)))
  const pending = await f.pending(third)
  const restore = { dataset: 'plans', record, revision: f.revision, base: 7, from: 2 }
  refused(await f.call('maya', 'record.restore', restore), 'forbidden')
  await delayed(f, async () => {
    await f.decide(pending)
    assert.deepEqual(await f.get('admin', 'record.restore', restore), {
      record,
      version: 8,
      restored_from: 2,
      merged: false,
      reset: ['status'],
    })
  })
  assert.partialDeepStrictEqual(await f.wait(third, 'failed'), {
    reason: 'stale',
    attempts: 0,
    action: 'did_not_happen',
    decisions: [{ state: 'approved' }],
  })
  assert.partialDeepStrictEqual(await f.get('maya', 'record.get', { dataset: 'plans', record }), {
    current: { version: 8, values: { discount: 15, status: 'draft' }, decided: false },
  })
  refused(await f.call('maya', 'run.start', f.start(record, 8)), 'blocked')
  assert.equal(f.receiver.attempts.length, 0)
})

test('access to a function cannot reveal a withheld source or release a waiting action', async (t) => {
  const f = await planning(false)
  t.after(f.close)
  await f.login('admin')
  const record = await f.create()
  await f.mark(record, 1)
  const request = f.start(record, 2)
  const run = id(await f.get('maya', 'run.start', request, 'launch'))
  const review = await f.pending(run)
  // Publishing a harmless description neither releases nor invalidates a pinned action.
  await publish(f, { put: [{ ...f.files.plans, description: 'Planned test announcements.' }] })
  await f.restart()
  // The edit above woke this run. Locking notifications below delays *new*
  // wakes, not recovery or a wake that DBOS already received. Wait for it
  // to save the second wait before submitting the decision.
  await until(
    async () =>
      (
        await f.app.pool.query(
          "select 1 from dbos.operation_outputs where workflow_uuid=$1 and function_name='DBOS.sleep'",
          ['run-' + run],
        )
      ).rowCount,
    (count) => count === 2,
  )
  assert.deepEqual(await f.inbox(), [review])
  const limited = await enroll(
    f,
    ['run.start', 'run.show', 'run.list', 'run.preview', 'record.get'],
    '2026',
    ['announce'],
  )
  t.after(() => limited.outside.close())
  for (const [tool, args] of [
    ['run_preview', request],
    ['run_show', { run }],
    ['run_start', { ...request, request_key: 'row' }],
  ] as const) {
    const r = await limited.outside.callTool(tool, args)
    assert.equal(r.ok, false)
    assert.doesNotMatch(JSON.stringify(r), /Weekend offer/)
  }
  assert.deepEqual(field((await limited.outside.callTool('run_list', {})).value, 'result'), [])
  assert.partialDeepStrictEqual(await f.get('sam', 'action.show', { run }), {
    intent: { input: { discount: 15 } },
  })
  await delayed(f, async () => {
    await f.decide(review)
    await publish(f, {
      put: [
        {
          kind: 'policy',
          name: 'stop',
          hide: ['dataset/plans.discount'],
          except: ['group/admins'],
        },
      ],
    })
    assert.partialDeepStrictEqual(await f.show(run, 'admin'), {
      state: 'waiting',
      attempts: 0,
      action: 'ready',
      decisions: [{ state: 'approved' }],
    })
    assert.equal(f.receiver.attempts.length, 0)
    refused(await f.call('sam', 'action.show', { run }), 'forbidden')
    refused(await f.call('maya', 'run.start', request, 'launch'), 'forbidden')
    refused(await f.call('maya', 'run.show', { run }), 'forbidden')
    assert.deepEqual(await f.get('maya', 'run.list'), [])
  })
  assert.partialDeepStrictEqual(await f.wait(run, 'failed', 'admin'), {
    attempts: 0,
    action: 'did_not_happen',
    reason: 'forbidden',
  })
  assert.equal(f.receiver.attempts.length, 0)
})

test('a question stops before the delayed wake when a plan loses its mark', async (t) => {
  const f = await planning()
  t.after(f.close)
  await f.login('leo')
  const record = await f.create()
  await f.mark(record, 1)
  const run = id(await f.get('maya', 'run.start', f.start(record, 2)))
  const form = await f.pending(run, 'leo')
  await delayed(f, async () => {
    await f.get('sam', 'record.update', f.edit(record, 2, { title: 'Another offer' }))
    assert.deepEqual(await f.inbox('leo'), [])
    const reply = { id: id(field(form, 'request'), 'id'), answer: { destination: 'private' } }
    refused(await sign(f, 'leo', 'input.answer', reply), 'stale')
  })
  assert.partialDeepStrictEqual(await f.wait(run, 'failed'), {
    reason: 'stale',
    attempts: 0,
    information: { answer: null, state: 'withdrawn' },
  })
  assert.equal(f.receiver.attempts.length, 0)
})

test('a day reaches the receiver exactly as reviewed, and a malformed one never leaves the server', async (t) => {
  const f = await fixture(true, datedPlans())
  t.after(f.close)
  await f.login('leo')
  const bad = ['someday', '2026-02-30', '2026-03-08T00:00:00Z']
  const remind = (due: string) => ({ function: 'remind', input: { code: 'one', due } })
  for (const due of bad)
    for (const operation of ['run.preview', 'run.start'])
      refused(await f.call('maya', operation, remind(due)), 'invalid_input')
  assert.deepEqual(await f.get('maya', 'run.list', {}), [])
  await f.wait(id(await f.get('maya', 'run.start', remind('2028-02-29'))), 'succeeded')
  const reminder = { code: 'one', due: '2028-02-29' }
  assert.deepEqual(
    f.receiver.accepted.map((e) => e.body),
    [reminder],
  )

  const write = { dataset: 'plans', revision: f.revision }
  const values = { title: 'Weekend offer', discount: 15, region: 'west', starts: '2026-03-08' }
  const record = id(await f.get('maya', 'record.create', { ...write, fields: values }), 'record')
  const mark = { ...write, record, base: 1, fields: { status: 'ready' } }
  result(await sign(f, 'maya', 'record.decide', mark))
  const row = { dataset: 'plans', record, version: 2 }
  const start = { function: 'announce', row, input: {} }
  const chosen = { plan_id: record, ...values }
  assert.partialDeepStrictEqual(await f.get('maya', 'run.preview', start), { input: chosen })
  const run = id(await f.get('maya', 'run.start', start))
  const question = await f.pending(run, 'leo')
  const reply = (deliver_on: string) => ({
    id: id(field(question, 'request'), 'id'),
    answer: { deliver_on },
  })
  for (const day of bad) refused(await sign(f, 'leo', 'input.answer', reply(day)), 'invalid_input')
  // A refused answer leaves the same question open and starts nothing.
  assert.deepEqual(await f.inbox('leo'), [question])
  assert.partialDeepStrictEqual(await f.show(run), { state: 'waiting', attempts: 0 })
  assert.equal(f.receiver.attempts.length, 1)
  assert.deepEqual(result(await sign(f, 'leo', 'input.answer', reply('2026-03-07'))), { run })
  const body = { ...chosen, deliver_on: '2026-03-07' }
  const review = await f.pending(run)
  assert.partialDeepStrictEqual(review, { intent: { input: body } })
  await f.decide(review)
  assert.partialDeepStrictEqual(await f.wait(run, 'succeeded'), { attempts: 1 })
  assert.equal(f.receiver.attempts.length, 2)
  assert.deepEqual(
    f.receiver.accepted.map((e) => e.body),
    [reminder, body],
  )
})
