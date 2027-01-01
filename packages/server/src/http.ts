import { Hono } from 'hono'
import { warehouseStatus, type Probes } from '@dipper/work'
import { bodyLimit } from 'hono/body-limit'
import { currentSession, type Identity } from '@dipper/identity'
import { limiter } from './limiter.ts'
import { outside } from './outside.ts'
import { devices } from './device.ts'
import { people, suspendRestored } from './people.ts'
import {
  catalog,
  currentPerson,
  diagnosticDrops,
  Refusal,
  matches,
  name,
  object,
  operation,
  registry,
  transaction,
  Type,
  uuid,
  type RequestOptions,
  type Operation,
  type Pool,
} from '@dipper/kernel'

const login = object({
  email: Type.String({ maxLength: 256 }),
  password: Type.String({ minLength: 1, maxLength: 128 }),
})
const decision = object({ nonce: uuid, password: login.properties.password, input: Type.Unknown() })
const whoami = operation({
  name: 'whoami',
  effect: 'read',
  input: object({}),
  output: object({ person: name }),
  authorize: ({ person }) => ({ target: 'person/' + person }),
  execute: ({ person }) => ({ person }),
})

function bearer(header: string | undefined) {
  return /^Bearer ([A-Za-z0-9.%]{1,256})$/.exec(header ?? '')?.[1]
}

export function api(
  pool: Pool,
  ids: Identity,
  operations: readonly Operation[],
  ready: () => boolean,
  origin: string,
  probes: Probes,
  reviewer?: string,
) {
  const app = new Hono()
  const status = operation({
    name: 'status',
    effect: 'read',
    input: object({}),
    output: object({
      server: Type.Literal('ready'),
      database: Type.Literal('ready'),
      workspace: Type.String(),
      worker: Type.Boolean(),
      warehouse: Type.Union(
        ['not_configured', 'unchecked', 'ready', 'unavailable'].map((value) => Type.Literal(value)),
      ),
      dropped_diagnostics: Type.Integer(),
    }),
    authorize({ workspace }) {
      if (workspace.policies('status.read', 'workspace/current').length)
        throw new Refusal('blocked')
      return { target: 'workspace/current' }
    },
    execute({ workspace, person }) {
      return {
        server: 'ready' as const,
        database: 'ready' as const,
        workspace: workspace.revision,
        worker: ready(),
        warehouse: warehouseStatus(workspace, person, probes),
        dropped_diagnostics: diagnosticDrops(),
      }
    },
  })
  const base = [whoami, status, ...(reviewer ? [suspendRestored(reviewer)] : people), ...operations]
  const auth = reviewer ? undefined : devices(pool, origin + '/mcp', catalog(base))
  const all = catalog([...base, ...(auth?.operations ?? [])])
  const invoke = registry(pool, all)
  const passwordAttempt = limiter()
  app.onError(catchAll)
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    if (c.req.header('origin') !== undefined || 'http://' + c.req.header('host') !== origin)
      return c.json({ code: 'forbidden' }, 403)
    if (c.req.path.startsWith('/v1/') && c.req.header('content-type') !== 'application/json')
      return c.json({ code: 'invalid_input' }, 415)
    await next()
    // A raw SDK Response need not inherit headers set before next().
    c.header('Cache-Control', 'no-store')
    return c.res
  })
  app.use(
    '*',
    bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ code: 'invalid_input' }, 413) }),
  )
  if (auth) outside(app, pool, origin, all, auth, invoke)
  app.post('/v1/login', async (c) => {
    const credentials: unknown = await c.req.json().catch(() => null)
    if (!matches(login, credentials)) return c.json({ code: 'invalid_input' }, 400)
    const handle = await passwordAttempt(() => ids.login(credentials.email, credentials.password))
    if (handle === undefined) return c.json({ code: 'rate_limited' }, 429)
    if (!handle) return c.json({ code: 'sign_in' }, 401)
    const session = await ids.resolve(handle)
    if (!session) return c.json({ code: 'sign_in' }, 401)
    try {
      const person = await transaction(pool, (tx) => currentPerson(tx, session.userId))
      if (reviewer && person !== reviewer) throw new Refusal('forbidden')
      return c.json({ handle, person })
    } catch {
      await ids.logout(handle)
      return c.json({ code: 'sign_in' }, 401)
    }
  })
  app.post('/v1/logout', async (c) => {
    const handle = bearer(c.req.header('authorization'))
    if (handle) await ids.logout(handle)
    return c.json({ ok: true })
  })
  app.post('/v1/:route{operations|decisions}/:name', async (c) => {
    const handle = bearer(c.req.header('authorization'))
    const session = handle ? await ids.resolve(handle) : null
    const body: unknown = await c.req.json().catch(() => null)
    const key = c.req.header('Idempotency-Key')
    const options: RequestOptions = key === undefined ? {} : { key }
    const limit = c.req.header('Dipper-Effect-Limit')
    if (limit !== undefined) options.limit = limit
    if (handle && session)
      options.stillSignedIn = async (tx) =>
        (await currentSession(tx, session)) &&
        (!reviewer || (await currentPerson(tx, session.userId)) === reviewer)
    let input = body
    if (c.req.param('route') === 'decisions') {
      if (!session || !handle) return c.json({ code: 'sign_in' }, 401)
      if (!matches(decision, body)) return c.json({ code: 'invalid_input' }, 400)
      const verified = await passwordAttempt(() => ids.verify(handle, body.password))
      if (verified === undefined) return c.json({ code: 'rate_limited' }, 429)
      options.proof = { nonce: body.nonce, verified }
      input = body.input
    }
    const reply = await invoke(session, c.req.param('name'), input, options)
    if (reply.ok) return c.json(reply)
    const status =
      reply.code === 'sign_in'
        ? 401
        : reply.code === 'invalid_input'
          ? 400
          : reply.code === 'unavailable'
            ? 503
            : 403
    return c.json(reply, status)
  })
  return app
}

function catchAll() {
  return Response.json({ code: 'unavailable' }, { status: 503 })
}
