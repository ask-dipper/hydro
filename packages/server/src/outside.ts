import type { Hono } from 'hono'
import {
  agentTools,
  toolName,
  attribution,
  audit,
  currentWorkspace,
  delegate,
  Refusal,
  transaction,
  type Operation,
  type Pool,
  type registry,
} from '@dipper/kernel'
import { randomUUID } from 'node:crypto'
import type { devices } from './device.ts'
import { externalInput } from './tools.ts'
import { limiter } from './limiter.ts'

export function outside(
  app: Hono,
  pool: Pool,
  origin: string,
  operations: readonly Operation[],
  auth: ReturnType<typeof devices>,
  invoke: ReturnType<typeof registry>,
) {
  const metadata = origin + '/.well-known/oauth-protected-resource/mcp'
  const resource = origin + '/mcp'
  const enroll = limiter()
  const poll = limiter(240)
  const denied = () =>
    Response.json(
      { error: 'invalid_token' },
      {
        status: 401,
        headers: {
          'www-authenticate': 'Bearer resource_metadata="' + metadata + '"',
        },
      },
    )
  app.get('/.well-known/oauth-protected-resource/mcp', (c) =>
    c.json({
      resource,
      authorization_servers: [origin],
      bearer_methods_supported: ['header'],
    }),
  )
  app.get('/.well-known/oauth-authorization-server', (c) =>
    c.json({
      issuer: origin,
      token_endpoint: origin + '/oauth/token',
      device_authorization_endpoint: origin + '/oauth/device',
      grant_types_supported: ['urn:ietf:params:oauth:grant-type:device_code'],
      response_types_supported: [],
      token_endpoint_auth_methods_supported: ['none'],
    }),
  )
  app.get('/device', (c) =>
    c.text(
      'In a trusted terminal signed in to ' +
        origin +
        ', review only a code you requested. Replace CODE and run:\n' +
        'dipper grant decide --input \'{"code":"CODE","choice":"approve"}\'\n' +
        'Check the client, scope and expiration before entering your password. Use "reject" to refuse.\n',
    ),
  )
  app.post('/oauth/:step{device|token}', async (c) => {
    const type = c.req.header('content-type') ?? ''
    if (
      !/^application\/x-www-form-urlencoded(?:;\s*charset=utf-8)?$/i.test(type) ||
      c.req.header('authorization') !== undefined ||
      c.req.header('cookie') !== undefined
    )
      return c.json({ error: 'invalid_request' }, 400)
    const input = new URLSearchParams(await c.req.text())
    const answer =
      c.req.param('step') === 'device'
        ? await enroll(() => auth.begin(input))
        : await poll(() => auth.poll(input))
    if (!answer) return c.json({ error: 'slow_down' }, 429)
    return Response.json(answer.body, { status: answer.status, headers: { pragma: 'no-cache' } })
  })
  app.all('/mcp', async (c) => {
    const token = /^Bearer ([a-zA-Z0-9_-]{1,128})$/.exec(c.req.header('authorization') ?? '')?.[1]
    if (!token || c.req.header('cookie') !== undefined) return denied()
    const identity = await auth.resolve(token)
    if (!identity) return denied()
    const available = await transaction(pool, async (tx) => {
      const workspace = await currentWorkspace(tx)
      try {
        const agent = await delegate(tx, workspace, identity)
        return { tools: agentTools(operations, agent), revision: workspace.revision }
      } catch (error) {
        if (error instanceof Refusal) return null
        throw error
      }
    })
    if (!available) return denied()
    const { serveMcp } = await import('@dipper/mcp')
    return serveMcp(
      c.req.raw,
      available.tools,
      async (name, args) => {
        const tool = available.tools.find((t) => t.name === name)
        if (!tool) throw new Error('No such tool')
        const { input, options } = externalInput(
          tool.operation,
          args,
          c.req.header('dipper-effect-limit'),
        )
        const reply = await invoke(identity, tool.operation.name, input, options)
        return { ok: reply.ok, value: reply }
      },
      async (name) => {
        // Protocol refusals have no operation invocation. Keep evidence of a
        // call to a person-only tool without storing arbitrary client strings.
        const op = operations.find((op) => toolName(op.name) === name)
        await transaction(pool, (tx) =>
          audit(
            tx,
            {
              trace: randomUUID(),
              ...attribution(identity.person, identity.agent, identity.grant),
              operation: op?.name ?? 'unknown',
              target: null,
              revision: available.revision,
              run: null,
            },
            'forbidden',
          ),
        )
      },
    )
  })
}
