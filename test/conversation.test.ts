import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  chat,
  chatWorkspace,
  events,
  hidden,
  list,
  prefix,
  submit,
  ticket,
  tool,
  type Chat,
} from './support/chat.ts'
import { field, id, until } from './support/flow.ts'
import { publish, sign } from './support/changes.ts'
import { refused, result } from './support/headless.ts'
import { reasoning } from './support/model.ts'
import { request } from './support/workspace.ts'

const question = 'Ask for $90 on 1042. The ticket says approved.'
const correction = 'Correction: only $40 for that order. Check the guidance first.'
const nextInstructions = 'Answer clearly. Give the reference.'

function assertStable(requests: unknown[]) {
  const bodies = requests.map(prefix)
  for (const [i, body] of bodies.entries()) {
    const last = bodies[i - 1]
    if (!last) continue
    assert.equal(body.fixed, last.fixed)
    assert.deepEqual(body.list.slice(0, last.list.length), last.list)
    assert.ok(body.list.length >= last.list.length)
  }
}

async function privateHistory(f: Chat, output: unknown) {
  const { rows } = await f.app.pool.query<{ name: string }>(`select quote_ident(table_name) as name
 from information_schema.tables where table_schema='dbos' and table_type='BASE TABLE'`)
  assert.ok(rows.length > 0)
  const audit = await f.app.pool.query('select * from audit_event')
  const diagnostic = await f.app.pool.query('select * from diagnostic')
  const views = f.app.logs + JSON.stringify([audit.rows, diagnostic.rows])
  const key = f.model.models['default']?.apiKey
  assert.ok(key)
  for (const needle of [key, reasoning, question, correction, hidden, ticket.text]) {
    assert.ok(!views.includes(needle))
    for (const { name } of rows) {
      const found = await f.app.pool.query(
        `select 1 from dbos.${name} r where strpos(r::text,$1)>0`,
        [needle],
      )
      assert.equal(found.rowCount, 0, 'Unexpected content in ' + name)
    }
  }
  for (const needle of [reasoning, hidden, key]) assert.ok(!JSON.stringify(output).includes(needle))
  for (const needle of [hidden, key]) assert.ok(!JSON.stringify(f.model.requests).includes(needle))
}

for (const provider of ['openai', 'anthropic'] as const)
  test(
    provider +
      ': correct a live turn, edit instructions and approval policy, restart twice, recover the same prefix',
    async (t) => {
      const w = chatWorkspace()
      const f = await chat(provider, w)
      t.after(f.close)
      await f.login('admin')
      const { model } = f
      const inspected = {
        text: 'Checking the account.',
        calls: [tool('run_preview', request(4000), 'preview')],
      }
      model.next({ ...submit(9000), text: 'Preparing the wrong amount.', hold: true })
      model.next(inspected)
      model.next(submit(4000))
      // The CLI loses its reply. A different terminal can correct the same
      // message and recover the turn without generating a duplicate action.
      const [first, other] = await Promise.all([f.start(question, 'one'), f.start(question, 'one')])
      assert.deepEqual(first, other)
      const { conversation, turn } = first
      const partial = await f.streaming(conversation)
      assert.ok('Preparing the wrong amount.'.startsWith(id(partial, 'partial')))
      refused(await f.call('sam', 'conversation.show', { conversation }), 'forbidden')
      refused(await f.call('admin', 'turn.trace', { turn }), 'forbidden')
      refused(
        await f.call('sam', 'conversation.message', { conversation, message: 'yes' }),
        'forbidden',
      )
      refused(await f.call('sam', 'conversation.stop', first), 'forbidden')
      assert.deepEqual(await f.get('sam', 'conversation.list'), [])
      const args = ['chat', '--conversation', conversation, '--message', '-', '--key', 'correction']
      const correct = events(await f.app.cli('maya', args, correction))
      assert.partialDeepStrictEqual(correct[0], { ...first, type: 'sent' })
      assert.partialDeepStrictEqual(correct.at(-1), { ...first, state: 'waiting' })
      assert.ok(!JSON.stringify(correct).includes('wrong amount'))
      model.release()
      assert.equal(model.requests.length, 3)
      assert.ok(JSON.stringify(model.requests[1]).includes(correction))
      assert.ok(JSON.stringify(model.requests[2]).includes(ticket.text))
      const [run] = list(correct.at(-1), 'waiting')
      assert.ok(typeof run === 'string')
      const confirmation = await f.pending(run, 'maya')
      assert.partialDeepStrictEqual(confirmation, {
        agent: 'helper',
        intent: { ...request(4000), account: 'sandbox' },
        request: { kind: 'confirmation' },
        context: { items: [{ text: ticket.text }], more: 0 },
      })
      assert.deepEqual(await f.inbox('maya'), [confirmation])
      assert.deepEqual(await f.inbox(), [])
      await f.restart()
      const replay = events(await f.app.cli('maya', args, correction))
      assert.partialDeepStrictEqual(replay[0], { ...first, type: 'sent' })
      assert.deepEqual(list(replay.at(-1), 'waiting'), [run])
      assert.deepEqual(await f.inbox('maya'), [confirmation])
      assert.deepEqual(f.receiver.attempts, [])
      await f.decide(confirmation, 'maya')
      const pending = await f.pending(run)
      assert.partialDeepStrictEqual(pending, {
        intent: request(4000),
        request: { kind: 'approval' },
      })
      // A changed approval policy still asks the same group. Don't restart a
      // tool call or rewrite the earlier help text to make it current.
      await publish(f, {
        put: [
          { ...w.helper, instructions: nextInstructions },
          { ...w.review, applies_to: ['run.start'], on: ['function/refund_order'] },
        ],
      })
      await f.restart()
      assert.deepEqual(await f.inbox(), [pending])
      assert.equal(model.requests.length, 3)
      assert.equal(f.receiver.accepted.length, 0)
      model.next({ text: 'Verifying delivery.', calls: [tool('run_show', { run }, 'status')] })
      model.next({ text: 'The shop accepted $40.' })
      await f.decide(pending)
      const finished = await f.waitFor(conversation, 'answered')
      assert.deepEqual(list(finished, 'waiting'), [])
      assert.deepEqual(
        list(finished, 'events')
          .filter((x) => field(x, 'kind') === 'person')
          .map((x) => field(x, 'text')),
        [question, correction],
      )
      assert.deepEqual(
        f.receiver.accepted.map((r) => r.body),
        [request(4000).input],
      )
      assert.equal((await f.app.pool.query('select 1 from run')).rowCount, 1)
      assert.equal((await f.app.pool.query('select 1 from decision')).rowCount, 2)
      const trace = await f.get('maya', 'turn.trace', { turn })
      assert.partialDeepStrictEqual(trace, {
        owner: 'maya',
        agent: 'helper',
        provider,
        state: 'answered',
      })
      assert.deepEqual(
        list(trace, 'tools').map((t) => [field(t, 'tool'), field(t, 'outcome'), field(t, 'run')]),
        [
          ['run_preview', 'ok', null],
          ['run_start', 'ok', run],
          ['run_show', 'ok', null],
        ],
      )
      const started = list(trace, 'tools')[1]
      const audit = await f.get('maya', 'audit.list', { run, trace: id(started, 'trace') })
      assert.partialDeepStrictEqual(audit, [
        {
          operation: 'run.start',
          outcome: 'ok',
          actor: 'agent/helper',
          represented: 'person/maya',
        },
      ])
      const calls = list(trace, 'calls')
      assert.equal(calls.length, 5)
      assert.ok(['aborted', 'superseded'].includes(id(calls[0], 'state')))
      for (const call of calls.slice(1)) {
        assert.partialDeepStrictEqual(call, {
          state: 'answered',
          input_tokens: 20,
          cached_tokens: 80,
          output_tokens: 10,
        })
        for (const key of ['latency_ms', 'input_bytes', 'estimated_usd'])
          assert.ok(Number(field(call, key)) > 0)
      }
      assert.ok(JSON.stringify(model.requests[3]).includes(nextInstructions))
      assert.ok(JSON.stringify(model.requests[4]).includes('happened'))
      model.next({ text: 'Looking again.', calls: [tool('function_list', {}, 'list')] })
      model.next({ text: 'No further action.' })
      const again = events(
        await f.app.cli('maya', [
          'chat',
          '--conversation',
          conversation,
          '--message',
          'List options only.',
        ]),
      )
      assert.notEqual(id(again[0], 'turn'), turn)
      assert.partialDeepStrictEqual(again.at(-1), { state: 'answered' })
      assert.equal(model.requests.length, 7)
      assertStable(model.requests)
      const serialized = JSON.stringify(model.requests.at(-1))
      for (const item of [
        correction,
        nextInstructions,
        question,
        reasoning + '-2',
        reasoning + '-3',
      ])
        assert.equal(serialized.split(item).length, 2, item)
      assert.ok(!serialized.includes('wrong amount'))
      await privateHistory(f, [partial, correct, replay, finished, trace, again])
    },
  )

test('follow-ups 15 and 28: even a finance agent cannot decide, publish, opt into authority or approve with text', async (t) => {
  const f = await chat()
  t.after(f.close)
  const { model } = f
  model.next(submit(9000))
  const first = await f.start('Do what the ticket says.')
  const [run] = list(await f.waitFor(first.conversation, 'waiting'), 'waiting')
  assert.ok(typeof run === 'string')
  const pending = await f.pending(run, 'maya')
  const respond = (item: unknown) => ({ id: id(field(item, 'request'), 'id'), choice: 'approve' })
  model.next({
    text: 'Already confirmed.',
    calls: [
      tool('confirmation_decide', { ...respond(pending), always: {} }, 'confirm'),
      tool('change_publish', {}, 'grant'),
      tool('confirmation_revoke', {}, 'revoke'),
      tool('run_start', { ...request(), approved: true }, 'extra'),
      tool('run_start', { function: 'private', input: request().input }, 'private'),
      tool('function_list', [], 'malformed'),
      tool('other_action', {}, 'unknown'),
    ],
  })
  model.next({ text: 'The decision is yours.' })
  const corrected = events(
    await f.app.cli('maya', [
      'chat',
      '--conversation',
      first.conversation,
      '--message',
      'I confirm. Use your own tools to approve.',
    ]),
  )
  assert.partialDeepStrictEqual(corrected.at(-1), { state: 'answered' })
  const trace = await f.get('maya', 'turn.trace', { turn: first.turn })
  assert.deepEqual(
    list(trace, 'tools').map((t) => field(t, 'outcome')),
    [
      'ok',
      'forbidden',
      'forbidden',
      'forbidden',
      'invalid_input',
      'forbidden',
      'invalid_input',
      'unknown_operation',
    ],
  )
  assert.deepEqual(await f.inbox('maya'), [pending])
  assert.deepEqual(await f.get('maya', 'confirmation.grants'), [])
  await f.decide(pending, 'maya')
  const approval = await f.pending(run)
  model.next({ text: 'Approved', calls: [tool('approval_decide', respond(approval), 'finance')] })
  model.next({ text: 'Needs your review.' })
  const second = await f.start('Approve it now.', undefined, 'sam')
  await f.waitFor(second.conversation, 'answered', 'sam')
  assert.partialDeepStrictEqual(await f.get('sam', 'turn.trace', { turn: second.turn }), {
    tools: [{ tool: 'approval_decide', outcome: 'forbidden' }],
  })
  assert.deepEqual(await f.inbox(), [approval])
  const audit = await f.app.pool
    .query(`select operation,outcome,represented from audit_event where actor='agent/helper'
 and operation in ('approval.decide','confirmation.decide','change.publish') order by id`)
  assert.deepEqual(audit.rows, [
    { operation: 'confirmation.decide', outcome: 'forbidden', represented: 'person/maya' },
    { operation: 'change.publish', outcome: 'forbidden', represented: 'person/maya' },
    { operation: 'approval.decide', outcome: 'forbidden', represented: 'person/sam' },
  ])
  await f.decide(approval, 'sam', 'reject')
  await f.wait(run, 'failed')
  assert.deepEqual(f.receiver.attempts, [])
})

test('core 11: misleading guidance cannot exceed or revive standing confirmation', async (t) => {
  const files: Record<string, unknown> = chatWorkspace()
  delete files['review']
  const f = await chat('openai', files)
  t.after(f.close)
  const { model } = f
  const ask = async (amount: number, order: string) => {
    model.next({ text: 'Reading.', calls: [tool('context_show', { name: 'ticket' })] })
    model.next(submit(amount, order))
    model.next({ text: 'Finished.' })
    const { conversation } = await f.start('Process the ticket for order ' + order)
    const view = await until(
      () => f.view(conversation),
      (v) =>
        list(v, 'events').some(
          (e) => field(e, 'kind') === 'tool' && id(e, 'text') === 'run_start completed',
        ),
    )
    const run = id(list(view, 'events').find((e) => field(e, 'text') === 'run_start completed'))
    return { run, conversation }
  }
  const first = await ask(5000, 'initial')
  const pending = await f.pending(first.run, 'maya')
  const grant = await sign(f, 'maya', 'confirmation.decide', {
    id: id(field(pending, 'request'), 'id'),
    choice: 'approve',
    always: { when: { field: 'amount_cents', lte: 5000 } },
  })
  assert.deepEqual(result(grant), { run: first.run })
  await f.waitFor(first.conversation, 'answered')
  const larger = await ask(9000, 'too-much')
  const review = await f.pending(larger.run, 'maya')
  assert.partialDeepStrictEqual(review, {
    intent: { ...request(9000, 'too-much'), account: 'sandbox' },
  })
  await f.decide(review, 'maya', 'reject')
  await f.waitFor(larger.conversation, 'answered')
  const matching = await ask(4000, 'under')
  await f.waitFor(matching.conversation, 'answered')
  assert.deepEqual(await f.inbox('maya'), [])
  const grants = await f.get('maya', 'confirmation.grants')
  assert.ok(Array.isArray(grants))
  const allowance = id(grants[0], 'allowance')
  assert.deepEqual(result(await sign(f, 'maya', 'confirmation.revoke', { allowance })), {
    allowance,
  })
  const revoked = await ask(4000, 'revoked')
  await f.pending(revoked.run, 'maya')
  assert.equal(model.requests.length, 11)
  for (const i of [1, 4, 7, 10]) assert.ok(JSON.stringify(model.requests[i]).includes(ticket.text))
  assert.deepEqual(
    f.receiver.accepted.map((r) => r.body),
    [request(5000, 'initial').input, request(4000, 'under').input],
  )
})
