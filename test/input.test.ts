import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, id, field, until } from './support/flow.ts'
import { publish, sign } from './support/changes.ts'
import { refused, result } from './support/headless.ts'
import { request } from './support/workspace.ts'
import { withInput } from './support/input.ts'
const answer = (item: unknown, destination = 'bay four') => ({
  id: id(field(item, 'request'), 'id'),
  answer: { destination },
})
test('an input wait survives a restart and supplies information, not approval', async (t) => {
  const files = withInput()
  const f = await fixture(true, files)
  t.after(f.close)
  await f.login('leo')
  const ask = request()
  const prompt = files.refund_order.steps[0]
  assert.partialDeepStrictEqual(await f.get('maya', 'run.preview', ask), { prompt })
  refused(
    await f.call('maya', 'run.start', { ...ask, input: { ...ask.input, destination: 'bypass' } }),
    'invalid_input',
  )
  const run = id(await f.get('maya', 'run.start', ask, 'initial'))
  const wait = async (state: string, reason?: string) => {
    const reply = await f.app.cli('maya', [
      'run',
      'wait',
      '--input',
      JSON.stringify({ run }),
      '--timeout',
      '10',
    ])
    assert.equal(reply.code, state === 'succeeded' ? 0 : 1, reply.stderr)
    assert.equal(reply.stderr, '')
    const body: unknown = JSON.parse(reply.stdout)
    assert.partialDeepStrictEqual(body, {
      ok: true,
      result: { run, state, ...(reason && { reason }) },
    })
    assert.doesNotMatch(reply.stdout, /bay four|amount_cents|destination|order|responder/)
  }
  const question = await f.pending(run, 'leo')
  await wait('waiting', 'input')
  assert.partialDeepStrictEqual(question, {
    request: { run, kind: 'input', state: 'pending', recipient: 'person/leo' },
    prompt,
    owner: 'maya',
    action: 'test.refund',
    connection: 'connection/shop',
  })
  assert.ok(!JSON.stringify(question).includes(ask.input.order))
  assert.deepEqual(await f.inbox('sam'), [])
  assert.deepEqual(await f.get('leo', 'inbox.list', { section: 'inputs' }), [question])
  assert.deepEqual(await f.get('leo', 'inbox.list', { section: 'inputs', offset: 1 }), [])
  assert.deepEqual(await f.get('leo', 'inbox.list', { section: 'decisions' }), [])
  refused(await f.call('maya', 'input.answer', answer(question)), 'forbidden')
  refused(
    await f.call('sam', 'approval.decide', { id: answer(question).id, choice: 'approve' }),
    'forbidden',
  )
  for (const value of ['x', 7, 'a'.repeat(33)]) {
    refused(
      await f.call('leo', 'input.answer', { ...answer(question), answer: { destination: value } }),
      'invalid_input',
    )
  }
  assert.equal(f.receiver.attempts.length, 0)
  await f.restart()
  assert.deepEqual(await f.inbox('leo'), [question])
  const supplied = answer(question)
  const receipt = await sign(f, 'leo', 'input.answer', supplied, 'answer-1')
  assert.deepEqual(result(receipt), { run })
  await wait('waiting', 'approval')
  assert.match(receipt.stderr, /Data, not approval/)
  assert.deepEqual(await f.get('leo', 'input.answer', supplied, 'answer-1'), { run })
  const late = await f.call('leo', 'input.answer', answer(question, 'other'))
  refused(late, 'stale')
  assert.doesNotMatch(late.stderr, /bay four/)
  assert.deepEqual(await f.inbox('leo'), [])
  const item = await f.pending(run)
  const body = { ...ask.input, ...supplied.answer }
  assert.partialDeepStrictEqual(item, { request: { kind: 'approval' }, intent: { input: body } })
  assert.equal(f.receiver.attempts.length, 0)
  await f.restart()
  await f.decide(item)
  await wait('succeeded')
  const done = await f.wait(run, 'succeeded')
  assert.partialDeepStrictEqual(done, {
    attempts: 1,
    owner: 'maya',
    intent: { input: body },
    original_input: ask.input,
    information: { state: 'answered', answer: supplied.answer, responder: 'leo' },
    decisions: [{ kind: 'approval', state: 'approved', responder: 'sam' }],
  })
  assert.deepEqual(field(done, 'original_input'), ask.input)
  assert.equal(f.receiver.attempts.length, 1)
  assert.deepEqual(
    f.receiver.accepted.map((e) => e.body),
    [body],
  )
  refused(await f.call('maya', 'run.rerun', { run }), 'blocked')
  await assert.rejects(
    f.app.pool.query("update input_request set answer='{}'::jsonb where run=$1", [run]),
    /Cannot rewrite/,
  )
  const audit = await f.app.pool.query(
    "select * from audit_event where run=$1 and operation='input.answer' and outcome='ok'",
    [run],
  )
  assert.equal(audit.rowCount, 1)
  assert.equal(field(audit.rows[0], 'actor'), 'person/leo')
  assert.doesNotMatch(JSON.stringify(audit.rows) + f.app.logs, /bay four/)
})
test('input routing is live, the schema is pinned and two respondents race for one answer', async (t) => {
  const files = withInput('group/responders')
  files.finance.members.push('person/admin')
  const f = await fixture(true, files)
  t.after(f.close)
  await Promise.all([f.login('admin'), f.login('leo')])
  const run = id(await f.get('maya', 'run.start', request()))
  const item = await f.pending(run, 'leo')
  assert.deepEqual(await f.inbox('maya'), [item])
  const edited = withInput('person/leo')
  const [replacement] = edited.refund_order.steps
  assert.ok(replacement && 'input' in replacement)
  replacement.input.schema.properties.destination.minLength = 23
  await publish(f, {
    put: [edited.refund_order, { ...files.responders, members: ['person/maya', 'person/sam'] }],
  })
  assert.deepEqual(await f.inbox('leo'), [])
  refused(await sign(f, 'leo', 'input.answer', answer(item)), 'forbidden')
  assert.deepEqual(await f.inbox('sam'), [item])
  const people = ['maya', 'sam'] as const
  const replies = await Promise.all(
    people.map((p) => sign(f, p, 'input.answer', answer(item, 'dock-' + p), p)),
  )
  const winner = people.find((_, i) => replies[i]?.code === 0)
  assert.ok(winner)
  for (const [i, reply] of replies.entries()) {
    if (people[i] === winner) assert.deepEqual(result(reply), { run })
    else {
      refused(reply, 'stale')
      assert.ok(!reply.stderr.includes('dock-' + winner))
    }
  }
  const approval = await f.pending(run, 'admin')
  assert.partialDeepStrictEqual(approval, {
    request: { kind: 'approval' },
    intent: { input: { destination: 'dock-' + winner } },
  })
  await f.decide(approval, 'admin')
  assert.partialDeepStrictEqual(await f.wait(run, 'succeeded'), {
    information: { responder: winner },
  })
  assert.equal(f.receiver.attempts.length, 1)
  assert.deepEqual(
    f.receiver.accepted.map((e) => e.body),
    [{ ...request().input, destination: 'dock-' + winner }],
  )
})
test('a person supplying action fields cannot also provide independent approval', async (t) => {
  const files = withInput('person/sam')
  files.finance.members.push('person/leo')
  const f = await fixture(true, files)
  t.after(f.close)
  await f.login('leo')
  const run = id(await f.get('maya', 'run.start', request()))
  const step = await f.pending(run)
  assert.deepEqual(result(await sign(f, 'sam', 'input.answer', answer(step))), { run })
  const finance = await f.pending(run, 'leo')
  assert.deepEqual(await f.inbox('sam'), [])
  const choice = { id: id(field(finance, 'request'), 'id'), choice: 'approve' }
  refused(await sign(f, 'sam', 'approval.decide', choice), 'forbidden')
  assert.equal(f.receiver.attempts.length, 0)
  await f.decide(finance, 'leo')
  assert.partialDeepStrictEqual(await f.wait(run, 'succeeded'), {
    information: { responder: 'sam' },
    decisions: [{ responder: 'leo' }],
  })
  assert.equal(f.receiver.attempts.length, 1)
})

test('expiry and cancellation close the request without supplying anything', async (t) => {
  const files = withInput('person/maya', '2s')
  const f = await fixture(true, files)
  t.after(f.close)
  const run = id(await f.get('maya', 'run.start', request()))
  const item = await f.pending(run, 'maya')
  const canceled = id(await f.get('maya', 'run.start', request(200, 'separate')))
  const withdrawn = await f.pending(canceled, 'maya')
  await f.get('maya', 'run.cancel', { run: canceled })
  refused(await f.call('maya', 'input.answer', answer(withdrawn)), 'stale')
  assert.partialDeepStrictEqual(await f.wait(canceled, 'canceled'), {
    information: { state: 'withdrawn', answer: null },
  })
  const closed = await until(
    () => f.show(run),
    (v) => field(v, 'state') === 'failed',
  )
  assert.partialDeepStrictEqual(closed, {
    reason: 'input_expired',
    action: 'did_not_happen',
    information: { state: 'expired', answer: null },
  })
  refused(await f.call('maya', 'input.answer', answer(item)), 'stale')
  assert.deepEqual(await f.inbox('maya'), [])
  assert.deepEqual(await f.inbox('sam'), [])
  assert.equal(f.receiver.attempts.length, 0)
})
