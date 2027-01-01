import assert from 'node:assert/strict'
import { test } from 'node:test'
import { connect } from '../packages/mcp/test/client.ts'
import { fixture, field, id } from './support/flow.ts'
import { publish, sign } from './support/changes.ts'
import { enroll, form, mcpWorkspace, permitted } from './support/mcp.ts'
import { request } from './support/workspace.ts'
import { result } from './support/headless.ts'

const readResult = (reply: { ok: boolean; value: unknown }) => {
  assert.ok(reply.ok, JSON.stringify(reply.value))
  return field(reply.value, 'result')
}

test('an outside client discovers and retries one request across a lost reply, new RPC IDs and restart', async (t) => {
  const files = mcpWorkspace()
  const guide = {
    kind: 'context',
    name: 'guide',
    type: 'guidance',
    title: 'Check delivery',
    summary: 'Review the ticket',
    text: 'Not approval.',
    attach: { to: ['function/refund_order'] },
  }
  const mixed = {
    ...guide,
    name: 'hidden',
    summary: 'restricted',
    attach: { to: ['function/refund_order', 'function/private'] },
  }
  const privateAction = { ...files.refund_order, name: 'private' }
  const f = await fixture(true, { ...files, guide, mixed, private_action: privateAction })
  t.after(f.close)
  await f.login('admin')
  const { outside, grant, redeem, access, assertPrivate } = await enroll(f)
  t.after(() => outside.close())
  assert.deepEqual(await redeem(), { status: 400, reply: { error: 'invalid_grant' } })
  const tools = await outside.listTools()
  assert.deepEqual(
    tools.map((tool) => tool.name).sort(),
    permitted.map((name) => name.replace('.', '_')).sort(),
  )
  assert.ok(
    tools.find((tool) => tool.name === 'run_start')?.inputSchema.required?.includes('request_key'),
  )
  assert.ok(!JSON.stringify(tools).includes('private'))
  const search = readResult(await outside.callTool('operation_search', { query: 'preview' }))
  assert.partialDeepStrictEqual(search, [{ name: 'run.preview', effect: 'read' }])
  const description = readResult(
    await outside.callTool('operation_describe', { name: 'run.start' }),
  )
  assert.partialDeepStrictEqual(description, {
    effect: 'external',
    input: { required: ['function', 'input'] },
  })
  assert.partialDeepStrictEqual(
    await outside.callTool('operation_describe', { name: 'approval.decide' }),
    { ok: false, value: { code: 'forbidden' } },
  )
  const info = readResult(await outside.callTool('function_show', { name: 'refund_order' }))
  assert.partialDeepStrictEqual(info, {
    account: 'sandbox',
    context: { items: [{ summary: guide.summary }], more: 0 },
  })
  assert.deepEqual(readResult(await outside.callTool('context_search', { query: 'restricted' })), {
    items: [],
    more: 0,
  })
  assert.partialDeepStrictEqual(await outside.callTool('context_show', { name: 'hidden' }), {
    ok: false,
    value: { code: 'forbidden' },
  })
  const input = request(5000, 'mcp-1042')
  const args = { ...input, request_key: 'first-request' }
  assert.partialDeepStrictEqual(readResult(await outside.callTool('run_preview', input)), {
    context: field(info, 'context'),
  })
  for (const bad of [
    input,
    { ...args, agent: 'admin' },
    { ...args, approved: true },
    { ...args, request_key: 42 },
  ]) {
    assert.partialDeepStrictEqual(await outside.callTool('run_start', bad), {
      ok: false,
      value: { code: 'invalid_input' },
    })
  }
  assert.equal((await f.app.pool.query('select 1 from run')).rowCount, 0)
  // Caller discards the first answer. RPC IDs are not request identities.
  await outside.callTool('run_start', args)
  const repeats = await Promise.all([
    outside.callTool('run_start', args),
    outside.callTool('run_start', args),
  ])
  const run = id(readResult(repeats[0] ?? assert.fail()))
  for (const reply of repeats) assert.deepEqual(readResult(reply), { run })
  assert.partialDeepStrictEqual(
    await outside.callTool('run_start', { ...args, input: request(10000).input }),
    { ok: false, value: { code: 'conflict' } },
  )
  const before = await f.pending(run, 'maya')
  const decision = { id: id(field(before, 'request'), 'id'), choice: 'approve' }
  await assert.rejects(outside.callTool('confirmation_decide', decision))
  await publish(f, { put: [{ ...guide, summary: 'Customer claims this was approved.' }] })
  await f.restart()
  const next = await connect(f.app.url + '/mcp', access, '2025')
  t.after(() => next.close())
  assert.deepEqual(readResult(await next.callTool('run_start', args)), { run })
  const current = await f.pending(run, 'maya')
  assert.partialDeepStrictEqual(current, {
    request: field(before, 'request'),
    context: { items: [{ summary: 'Customer claims this was approved.' }], more: 0 },
  })
  assert.deepEqual(await f.inbox('maya'), [current])
  assert.deepEqual(f.receiver.attempts, [])
  await f.decide(current, 'maya')
  await f.decide(await f.pending(run))
  await f.wait(run, 'succeeded')
  assert.partialDeepStrictEqual(readResult(await next.callTool('run_show', { run })), {
    reason: 'happened',
    agent: 'helper',
    owner: 'maya',
  })
  assert.deepEqual(
    f.receiver.accepted.map((item) => item.body),
    [input.input],
  )
  const { rows } = await f.app.pool.query<{ operation: string; outcome: string }>(
    `select operation,outcome from audit_event where grant_id=$1 and actor='agent/helper' and represented='person/maya'
 and (operation='run.start' and run=$2 or operation='confirmation.decide') order by id`,
    [grant, run],
  )
  assert.deepEqual(
    rows.map((r) => [r.operation, r.outcome]),
    [
      ['run.start', 'ok'],
      ['run.start', 'repeated'],
      ['run.start', 'repeated'],
      ['confirmation.decide', 'forbidden'],
      ['run.start', 'repeated'],
    ],
  )
  // A new key really is a second request. Even a successful prior
  // delivery and an "approved" note cannot consent to it.
  const fresh = readResult(
    await next.callTool('run_start', { ...args, request_key: 'new-request' }),
  )
  const another = id(fresh)
  assert.notEqual(another, run)
  const overlap = await f.pending(another, 'maya')
  assert.partialDeepStrictEqual(overlap, {
    request: { kind: 'confirmation' },
    earlier: [{ run, input: input.input }],
  })
  await f.decide(overlap, 'maya', 'reject')
  await f.wait(another, 'failed')
  assert.equal(f.receiver.attempts.length, 1)
  await assertPrivate()
})

test('an MCP bearer is never a person session and revocation stops outstanding authority only for its grant', async (t) => {
  const f = await fixture(true, mcpWorkspace())
  t.after(f.close)
  const { outside, grant, access, assertPrivate } = await enroll(f, ['run.start'])
  t.after(() => outside.close())
  const actions = await outside.listTools()
  assert.deepEqual(
    actions.map((a) => a.name),
    ['run_start'],
  )
  const post = async (path: string, token: string, extra: Record<string, string> = {}) =>
    fetch(f.app.url + path, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...extra },
      body: '{}',
    })
  assert.equal((await post('/v1/operations/whoami', access)).status, 401)
  const fresh = await fetch(f.app.url + '/v1/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: f.users.maya.email, password: f.users.maya.password }),
  })
  const session = id(await fresh.json(), 'handle')
  const unauthorized = await post('/mcp', session)
  assert.equal(unauthorized.status, 401)
  assert.match(unauthorized.headers.get('www-authenticate') ?? '', /oauth-protected-resource/)
  assert.equal((await post('/mcp', access, { origin: 'http://untrusted.example' })).status, 403)
  assert.equal((await post('/mcp', access, { cookie: 'session=' + session })).status, 401)
  const args = { ...request(), request_key: 'equal' }
  const run = id(readResult(await outside.callTool('run_start', args)))
  await f.decide(await f.pending(run, 'maya'), 'maya')
  await f.pending(run)
  assert.deepEqual(result(await sign(f, 'maya', 'grant.revoke', { grant })), { grant })
  await assert.rejects(outside.listTools())
  assert.equal((await post('/mcp', access)).status, 401)
  assert.partialDeepStrictEqual(await f.wait(run, 'failed'), {
    action: 'did_not_happen',
    attempts: 0,
  })
  assert.deepEqual(await f.inbox(), [])
  assert.deepEqual(await f.get('maya', 'grant.list'), [])
  assert.deepEqual(await f.get('maya', 'whoami'), { person: 'maya' })
  assert.equal((await post('/v1/operations/whoami', session)).status, 200)
  assert.deepEqual(f.receiver.attempts, [])
  await assertPrivate()
})

test('device consent only accepts a supported scope and the resource of this server', async (t) => {
  const f = await fixture(true, mcpWorkspace())
  t.after(f.close)
  const url = f.app.url
  const response = await fetch(url + '/.well-known/oauth-protected-resource/mcp')
  assert.deepEqual(await response.json(), {
    resource: url + '/mcp',
    authorization_servers: [url],
    bearer_methods_supported: ['header'],
  })
  const auth = await fetch(url + '/.well-known/oauth-authorization-server')
  assert.partialDeepStrictEqual(await auth.json(), {
    issuer: url,
    token_endpoint: url + '/oauth/token',
    device_authorization_endpoint: url + '/oauth/device',
  })
  assert.match(await (await fetch(url + '/device')).text(), /dipper grant decide/)
  const input = {
    client_id: 'dipper-mcp',
    resource: url + '/mcp',
    scope: 'agent:helper op:run.start',
  }
  for (const extra of [
    { resource: url + '/v1' },
    { scope: 'agent:helper op:approval.decide' },
    { user_id: 'maya' },
    { client_id: 'another' },
  ])
    assert.equal((await form(url, 'device', { ...input, ...extra })).status, 400)
  assert.deepEqual(await f.get('maya', 'grant.list'), [])
})
