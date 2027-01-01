import assert from 'node:assert/strict'
import { connect, type Protocol } from '../../packages/mcp/test/client.ts'
import { id, type fixture } from './flow.ts'
import { sign } from './changes.ts'
import { result } from './headless.ts'
import { delegatedWorkspace } from './agent.ts'

export const permitted = [
  'run.start',
  'run.preview',
  'run.show',
  'function.list',
  'function.show',
  'context.search',
  'context.show',
  'operation.search',
  'operation.describe',
]
export function mcpWorkspace() {
  const w = delegatedWorkspace()
  return {
    ...w,
    helper: {
      ...w.helper,
      tools: {
        ...w.helper.tools,
        operations: [...new Set([...permitted, ...w.helper.tools.operations])],
      },
    },
  }
}

type Fixture = Awaited<ReturnType<typeof fixture>>
export const form = async (origin: string, step: string, params: Record<string, string>) => {
  const response = await fetch(origin + '/oauth/' + step, {
    method: 'POST',
    body: new URLSearchParams(params),
    redirect: 'error',
  })
  assert.match(response.headers.get('cache-control') ?? '', /no-store/)
  const reply: unknown = await response.json()
  return { status: response.status, reply }
}

export async function enroll(
  f: Fixture,
  ops = permitted,
  protocol: Protocol = '2026',
  functions = ['refund_order'],
) {
  const origin = f.app.url
  const resource = origin + '/mcp'
  const client = { client_id: 'dipper-mcp', resource }
  const scope = [
    'agent:helper',
    ...functions.map((fn) => 'fn:' + fn),
    ...ops.map((op) => 'op:' + op),
  ].join(' ')
  const { status, reply } = await form(origin, 'device', { ...client, scope })
  assert.equal(status, 200)
  assert.equal(id(reply, 'verification_uri'), origin + '/device')
  const code = id(reply, 'user_code')
  const device_code = id(reply, 'device_code')
  const approved = await sign(f, 'maya', 'grant.decide', { code, choice: 'approve' })
  const grant = id(result(approved), 'grant')
  assert.ok(approved.stderr.includes(resource))
  assert.ok(approved.stderr.includes('maya'))
  assert.ok(!approved.stderr.includes(device_code))
  for (const op of ops) assert.ok(approved.stderr.includes(op))
  const redeem = () =>
    form(origin, 'token', {
      ...client,
      device_code,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    })
  const token = await redeem()
  assert.equal(token.status, 200)
  assert.equal(id(token.reply, 'token_type'), 'Bearer')
  const access = id(token.reply, 'access_token')
  const outside = await connect(resource, access, protocol)
  const assertPrivate = async () => {
    const { rows } = await f.app.pool.query('select * from audit_event')
    const views = f.app.logs + JSON.stringify([rows, await f.get('maya', 'grant.list')])
    assert.ok(![access, device_code, code].some((secret) => views.includes(secret)))
  }
  return { outside, access, grant, redeem, assertPrivate }
}
