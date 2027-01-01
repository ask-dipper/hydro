import assert from 'node:assert/strict'
import { test } from 'node:test'
import { delegated, delegatedWorkspace, helper } from './support/agent.ts'
import { field, id } from './support/flow.ts'
import { publish } from './support/changes.ts'
import { request } from './support/workspace.ts'
import { refused } from './support/headless.ts'

function denied(value: unknown) {
  assert.partialDeepStrictEqual(value, { ok: false, code: 'forbidden' })
  assert.doesNotMatch(JSON.stringify(value), /challenge|result|amount_cents/)
}

test('an agent asks its person, then finance; neither confirmation nor approval is a tool', async (t) => {
  const f = await delegated()
  t.after(f.close)
  await f.login('admin')
  const input = request(9000)
  const start = () => f.agentStart(input, 'same-request')
  const runs = await Promise.all([start(), start(), start()])
  const run = runs[0] ?? assert.fail()
  assert.equal(new Set(runs).size, 1)
  const question = await f.pending(run, 'maya')
  assert.partialDeepStrictEqual(question, {
    owner: 'maya',
    agent: 'helper',
    request: { kind: 'confirmation' },
    intent: { ...input, account: 'sandbox' },
  })
  assert.deepEqual(await f.inbox(), [])
  const answer = { id: id(field(question, 'request'), 'id'), choice: 'approve' }
  denied(await f.agentCall('confirmation.decide', answer))
  assert.equal(await start(), run)
  await f.restart()
  assert.deepEqual(await f.inbox('maya'), [question])
  await f.decide(question, 'maya')
  const approval = await f.pending(run)
  assert.partialDeepStrictEqual(approval, { request: { kind: 'approval' }, agent: 'helper' })
  denied(
    await f.agentCall(
      'approval.decide',
      { ...answer, id: id(field(approval, 'request'), 'id') },
      undefined,
      f.as('sam'),
    ),
  )
  denied(await f.agentCall('approval.decide', answer, undefined, f.as('admin')))
  assert.equal(f.receiver.attempts.length, 0)
  await f.decide(approval)
  assert.partialDeepStrictEqual(await f.wait(run, 'succeeded'), {
    agent: 'helper',
    owner: 'maya',
    attempts: 1,
  })
  assert.equal(f.receiver.accepted.length, 1)
  assert.deepEqual(f.receiver.accepted[0]?.body, input.input)
  assert.partialDeepStrictEqual(await f.get('maya', 'audit.list', { run }), [
    {
      operation: 'test.refund',
      actor: 'agent/helper',
      represented: 'person/maya',
      outcome: 'sending',
    },
    { operation: 'confirmation.decide', actor: 'person/maya', outcome: 'ok' },
    { operation: 'run.start', actor: 'agent/helper', represented: 'person/maya', outcome: 'ok' },
  ])
  assert.partialDeepStrictEqual(await f.get('admin', 'audit.list'), [
    {
      operation: 'approval.decide',
      actor: 'agent/helper',
      represented: 'person/sam',
      outcome: 'forbidden',
    },
    { operation: 'confirmation.decide', actor: 'agent/helper', outcome: 'forbidden' },
  ])
})

test('follow-up 14: an administrator’s agent can propose but cannot publish authority or sign for a person', async (t) => {
  const f = await delegated()
  t.after(f.close)
  await f.login('admin')
  const admin = f.as('admin')
  const draft = await f.agentCall(
    'change.propose',
    { base: f.revision, remove: ['policy/review'] },
    undefined,
    admin,
  )
  assert.ok(draft.ok)
  denied(await f.agentCall('change.publish', draft.result, undefined, admin))
  assert.partialDeepStrictEqual(await f.get('admin', 'change.show', draft.result), {
    state: 'draft',
    authority: true,
  })
  const owner = await f.agentStart(request(), undefined, admin)
  assert.partialDeepStrictEqual(await f.pending(owner, 'admin'), {
    agent: 'helper',
    request: { kind: 'confirmation' },
  })
  refused(await f.call('admin', 'run.start', { ...request(), agent: 'helper' }), 'invalid_input')
  assert.equal(f.receiver.attempts.length, 0)
})

test('follow-up 20: keys and tool limits are scoped by agent, represented person and external grant', async (t) => {
  const f = await delegated()
  t.after(f.close)
  const key = 'retry'
  const input = request()
  const grants = await Promise.all([
    f.external('maya', ['run.start']),
    f.external('maya', ['run.start']),
  ])
  const identities = [f.as(), f.as('leo'), ...grants]
  const runs = await Promise.all(identities.map((as) => f.agentStart(input, key, as)))
  const direct = id(await f.get('maya', 'run.start', input, key))
  assert.equal(new Set([...runs, direct]).size, 5)
  for (const [i, as] of identities.entries())
    assert.equal(await f.agentStart(input, key, as), runs[i])
  const first = grants[0] ?? assert.fail()
  denied(await f.agentCall('run.show', { run: runs[2] }, undefined, first))
  denied(await f.agentCall('run.start', input, key, { ...first, person: 'leo' }))
  assert.partialDeepStrictEqual(await f.agentCall('run.start', request(2000), key, first), {
    code: 'conflict',
  })
  denied(await f.agentCall('run.start', input, key, await f.external('maya', ['run.start'], [])))
  denied(await f.agentCall('run.start', input, key, f.as('sam')))
  await f.app.pool.query('update agent_grant set revoked_at=clock_timestamp() where id=$1', [
    first.grant,
  ])
  denied(await f.agentCall('run.start', input, key, first))
  assert.equal((await f.app.pool.query('select * from run')).rowCount, 5)
  assert.equal(f.receiver.attempts.length, 0)
})

test('a decision cannot outlive its grant, even before the run receives its wake', async (t) => {
  const f = await delegated()
  t.after(f.close)
  const outside = await f.external('maya', ['run.start'])
  const run = await f.agentStart(request(), 'deadline', outside)
  const confirmation = await f.pending(run, 'maya')
  await f.decide(confirmation, 'maya')
  const approval = await f.pending(run)
  const { rows } = await f.app.pool.query<{ expires: number }>(
    'select floor(extract(epoch from expires_at)*1000)::float8 as expires from agent_grant where id=$1',
    [outside.grant],
  )
  const expiry = rows[0]?.expires
  assert.equal(field(field(confirmation, 'request'), 'expires'), expiry)
  assert.equal(field(field(approval, 'request'), 'expires'), expiry)
  // Bring the deadline forward, without any worker intervention.
  await f.app.pool.query('update agent_grant set expires_at=clock_timestamp() where id=$1', [
    outside.grant,
  ])
  assert.deepEqual(await f.inbox(), [])
  const answer = { id: id(field(approval, 'request'), 'id'), choice: 'approve' }
  refused(
    await f.call('sam', 'approval.decide', answer, undefined, f.users.sam.password),
    'forbidden',
  )
  assert.equal(f.receiver.attempts.length, 0)
  const { rowCount } = await f.app.pool.query(
    "select 1 from decision where run=$1 and kind='approval' and state='approved'",
    [run],
  )
  assert.equal(rowCount, 0)
})

test('tool access lost after confirmation stops an already submitted agent request', async (t) => {
  const files = delegatedWorkspace()
  const other = { ...files.refund_order, name: 'other' }
  const f = await delegated({ ...files, other })
  t.after(f.close)
  await f.login('admin')
  denied(
    await f.agentCall('run.start', { ...request(), function: 'other' }, undefined, f.as('admin')),
  )
  denied(await f.agentCall('run.rerun', {}, undefined, f.as('admin')))
  const run = await f.agentStart(request())
  await f.decide(await f.pending(run, 'maya'), 'maya')
  await f.pending(run)
  await publish(f, { put: [{ ...helper, tools: { ...helper.tools, functions: [] } }] })
  await f.restart()
  assert.partialDeepStrictEqual(await f.wait(run, 'failed'), {
    action: 'did_not_happen',
    reason: 'forbidden',
    attempts: 0,
  })
  denied(await f.agentCall('run.show', { run }))
  const list = await f.agentCall('run.list', {})
  assert.ok(list.ok)
  assert.deepEqual(list.result, [])
  assert.deepEqual(await f.inbox(), [])
  assert.deepEqual(f.receiver.accepted, [])
})
