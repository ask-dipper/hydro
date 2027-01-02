import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chat, chatWorkspace, list, submit, ticket, tool } from './support/chat.ts'
import { field, fixture, id, until } from './support/flow.ts'
import { publish, sign } from './support/changes.ts'
import { refused, result } from './support/headless.ts'
import { request } from './support/workspace.ts'

test('a model is optional, and an external turn is not a read or a local edit', async (t) => {
  const f = await fixture(true, chatWorkspace())
  t.after(f.close)
  for (const limit of ['read', 'write'])
    refused(
      await f.app.cli('maya', ['chat', '--message', 'Pay', '--effect-limit', limit]),
      'effect_limit',
    )
  refused(await f.app.cli('maya', ['chat', '--message', 'Find orders.']), 'ai_disabled')
  assert.deepEqual(await f.get('maya', 'conversation.list'), [])
  assert.partialDeepStrictEqual(await f.get('maya', 'run.preview', request()), {
    context: { items: [{ text: ticket.text }] },
  })
  assert.deepEqual(f.receiver.attempts, [])
})

test('follow-up 27: narrowing access closes even a live response, a waiting turn and their history across a revert', async (t) => {
  const f = await chat()
  t.after(f.close)
  await f.login('admin')
  const { model } = f
  model.next(submit())
  const first = await f.start('Issue 50.')
  const [run] = list(await f.waitFor(first.conversation, 'waiting'), 'waiting')
  assert.ok(typeof run === 'string')
  const waiting = await f.pending(run, 'maya')
  model.next({ text: 'Checking.', calls: [tool('context_show', { name: 'ticket' })] })
  model.next({ ...submit(1200, 'another'), text: 'I saw restricted data.', hold: true })
  const second = await f.start('Summarize my ticket.')
  await f.streaming(second.conversation)
  assert.ok(JSON.stringify(model.requests[2]).includes(ticket.text))
  refused(
    await f.call('maya', 'conversation.start', { agent: 'helper', message: 'Another.' }),
    'turn_slots',
  )
  await publish(f, { put: [{ ...ticket, visible_to: ['group/admins', 'group/finance'] }] })
  model.release()
  const closed = await until(
    () => f.get('maya', 'conversation.list'),
    (items) => Array.isArray(items) && items.every((item) => field(item, 'state') === 'failed'),
  )
  assert.ok(Array.isArray(closed))
  assert.equal(closed.length, 2)
  const current = await f.pending(run, 'maya')
  assert.deepEqual(field(current, 'request'), field(waiting, 'request'))
  assert.ok(!JSON.stringify(current).includes(ticket.text))
  await publish(f, { put: [ticket] })
  await f.restart()
  for (const { conversation, turn } of [first, second]) {
    refused(
      await f.call('maya', 'conversation.message', { conversation, message: 'Summarize.' }),
      'conversation_closed',
    )
    refused(await f.call('maya', 'conversation.show', { conversation }), 'conversation_closed')
    refused(await f.call('maya', 'turn.trace', { turn }), 'conversation_closed')
  }
  assert.equal((await f.app.pool.query('select 1 from run')).rowCount, 1)
  assert.equal(
    (
      await f.app.pool.query(
        "select 1 from conversation_message where content like '%I saw restricted%'",
      )
    ).rowCount,
    0,
  )
  assert.equal(model.requests.length, 3)
  model.next({ text: 'A new conversation.' })
  const fresh = await f.start('Hello')
  await f.waitFor(fresh.conversation, 'answered')
  const body = JSON.stringify(model.requests.at(-1))
  assert.ok(!body.includes(ticket.text) && !body.includes('Summarize my ticket'))
  assert.deepEqual(f.receiver.attempts, [])
})

test('stop applies to exactly one turn, not the run, and a new turn never inherits unsent calls', async (t) => {
  const f = await chat()
  t.after(f.close)
  const { model } = f
  model.next(submit(3400))
  const ref = await f.start('Request.')
  const { conversation } = ref
  const [run] = list(await f.waitFor(conversation, 'waiting'), 'waiting')
  assert.ok(typeof run === 'string')
  const confirm = await f.pending(run, 'maya')
  assert.deepEqual(await f.get('maya', 'conversation.stop', ref, 'stop'), ref)
  await f.waitFor(conversation, 'stopped')
  await f.restart()
  await f.decide(confirm, 'maya')
  await f.decide(await f.pending(run))
  await f.wait(run, 'succeeded')
  assert.equal(model.requests.length, 1)
  model.next({ ...submit(9300), text: 'Should not appear.', hold: true })
  const next = await f.get('maya', 'conversation.message', {
    conversation,
    message: 'New question.',
  })
  await f.streaming(conversation)
  refused(await f.call('maya', 'conversation.stop', ref), 'stale')
  assert.deepEqual(await f.get('maya', 'conversation.stop', ref, 'stop'), ref)
  assert.partialDeepStrictEqual(await f.view(conversation), { state: 'running' })
  assert.deepEqual(await f.get('maya', 'conversation.stop', next), next)
  model.release()
  assert.partialDeepStrictEqual(await f.view(conversation), { state: 'stopped', partial: '' })
  model.next({ text: 'No action.' })
  const last = await f.get('maya', 'conversation.message', {
    conversation,
    message: 'How is it going?',
  })
  assert.notEqual(id(last, 'turn'), id(next, 'turn'))
  await f.waitFor(conversation, 'answered')
  assert.ok(!JSON.stringify(model.requests.at(-1)).includes('Should not appear'))
  assert.deepEqual(
    f.receiver.accepted.map((r) => r.body),
    [request(3400).input],
  )
  assert.equal((await f.app.pool.query('select 1 from run')).rowCount, 1)
})

test('suspension followed by immediate reactivation never revives saved authority', async (t) => {
  const f = await chat()
  t.after(f.close)
  await f.login('admin')
  f.model.next({ ...submit(), text: 'Submitting an external action.', hold: true })
  const { conversation } = await f.start('Refund.')
  await f.streaming(conversation)
  for (const action of ['suspend', 'activate'])
    assert.deepEqual(result(await sign(f, 'admin', 'person.' + action, { person: 'maya' })), {
      person: 'maya',
    })
  f.model.release()
  assert.equal((await f.app.cli('maya', ['logout'])).code, 0)
  await f.login('maya')
  await f.restart()
  refused(await f.call('maya', 'conversation.show', { conversation }), 'conversation_closed')
  assert.equal(f.model.requests.length, 1)
  assert.equal((await f.app.pool.query('select 1 from run')).rowCount, 0)
  assert.deepEqual(await f.inbox('maya'), [])
  assert.deepEqual(f.receiver.attempts, [])
})

test('model loops, malformed calls, duplicate IDs, provider failures and oversized answers end safely', async (t) => {
  const f = await chat()
  t.after(f.close)
  const { model } = f
  const harmless = tool('function_list', {})
  const dangerous = tool('run_start', request())
  const check = async (reason: string, tools: number) => {
    const ref = await f.start('Check.')
    const view = await until(
      () => f.view(ref.conversation),
      (v) => field(v, 'state') !== 'running',
    )
    assert.equal(field(view, 'state'), 'failed')
    assert.equal(field(view, 'reason'), reason)
    const trace = await f.get('maya', 'turn.trace', { turn: ref.turn })
    assert.equal(list(trace, 'tools').length, tools)
    return list(trace, 'calls')
  }
  const calls = await check('unavailable', 0)
  assert.partialDeepStrictEqual(calls, [{ state: 'unavailable', estimated_usd: null }])
  model.next({ text: 'Ambiguous references.', calls: [dangerous, dangerous] })
  await check('invalid', 0)
  model.next({ text: 'Bad id.', calls: [{ ...dangerous, id: 'invalid id' }] })
  await check('invalid', 0)
  model.next({
    text: 'Too large.',
    calls: Array.from({ length: 9 }, (_, i) => ({ ...dangerous, id: 'big' + i })),
  })
  await check('limit_reached', 0)
  for (let i = 0; i < 12; i++)
    model.next({ text: 'Again.', calls: [{ ...harmless, id: 'loop' + i }] })
  assert.equal((await check('limit_reached', 12)).length, 12)
  assert.equal(model.requests.length, 16)
  assert.equal((await f.app.pool.query('select 1 from run')).rowCount, 0)
  assert.deepEqual(f.receiver.attempts, [])
})

test('three consecutive permission denials stop a turn early with denial_limit', async (t) => {
  const f = await chat()
  t.after(f.close)
  const { model } = f
  // Calling an operation outside the agent's permitted tool set returns `forbidden`.
  for (let i = 0; i < 4; i++)
    model.next({
      text: 'Trying again.',
      calls: [{ ...tool('context_show', { name: 'nonexistent_restricted' }), id: 'deny' + i }],
    })
  const ref = await f.start('Try restricted reads.')
  const view = await until(
    () => f.view(ref.conversation),
    (v) => field(v, 'state') !== 'running',
  )
  assert.equal(field(view, 'state'), 'failed')
  assert.equal(field(view, 'reason'), 'denial_limit')
  const trace = await f.get('maya', 'turn.trace', { turn: ref.turn })
  assert.equal(list(trace, 'tools').length, 3)
  assert.equal(model.requests.length, 3)
})
