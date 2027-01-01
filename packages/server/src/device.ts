// OAuth device authorization (RFC 8628) for outside agents, without a web page.
// A signed-in person decides at the trusted CLI. Nothing here is a sign-in.
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import {
  attribution,
  audit,
  configuredAgent,
  currentWorkspace,
  delegate,
  matches,
  name,
  object,
  one,
  operation,
  Refusal,
  requireAccess,
  rows,
  toolScope,
  transaction,
  Type,
  uuid,
  type Delegation,
  type Operation,
  type Pool,
  type Static,
  type ToolScope,
  type Tx,
  type Workspace,
} from '@dipper/kernel'

const clientId = 'dipper-mcp'
const grantType = 'urn:ietf:params:oauth:grant-type:device_code'
const tokenPattern = /^dmcp_[A-Za-z0-9_-]{43}$/
// Consonants only, so a code is easy to type and never spells a word. 20^12 is about 2^52.
const letters = 'BCDFGHJKLMNPQRSTVWXZ'
const code = Type.String({ pattern: '^[A-Za-z]{4}-?[A-Za-z]{4}-?[A-Za-z]{4}$' })

interface Answer {
  status: number
  body: object
}
const refuse = (error: string): Answer => ({ status: 400, body: { error } })
const digest = (secret: string) => createHash('sha256').update(secret).digest()
const secret = () => randomBytes(32).toString('base64url')
const userDigest = (typed: string) => digest(typed.replaceAll('-', '').toUpperCase())

// Exactly these parameters, once each.
function exact(input: URLSearchParams, names: string[]) {
  return input.size === names.length && names.every((key) => input.has(key))
}

function parseScope(text: string, supported: ReadonlySet<string>) {
  const parts = text.split(' ')
  const of = (kind: string) =>
    parts
      .filter((part) => part.startsWith(kind + ':'))
      .map((part) => part.slice(kind.length + 1))
      .toSorted()
  const [agent] = of('agent')
  const tools = { operations: of('op'), functions: of('fn') }
  // Fails on a second agent or an unknown kind of scope.
  const known = 1 + tools.operations.length + tools.functions.length
  if (known !== parts.length || !tools.operations.length) return null
  if (!matches(name, agent) || !matches(toolScope, tools)) return null
  return tools.operations.every((op) => supported.has(op)) ? { agent, ...tools } : null
}

const request = object({
  id: uuid,
  client: Type.String(),
  resource: Type.String(),
  agent: name,
  ...toolScope.properties,
  access_expires: Type.String(),
  expired: Type.Boolean(),
  state: Type.Union([
    Type.Literal('pending'),
    Type.Literal('approved'),
    Type.Literal('rejected'),
    Type.Literal('issued'),
  ]),
  person: Type.Union([name, Type.Null()]),
  early: Type.Boolean(),
})
const selectRequest = `select id,client,resource,agent,operations,functions,
  access_expires_at::text as access_expires,expires_at<=clock_timestamp() as expired,state,person,
  coalesce(polled_at+make_interval(secs=>poll_seconds)>clock_timestamp(),false) as early
  from device_request`

const reference = object({ grant: uuid })
const grant = object({
  grant: uuid,
  person: name,
  agent: name,
  client: Type.String(),
  ...toolScope.properties,
  issued: Type.String(),
  expires: Type.String(),
})
const selectGrant = `select id as grant,person,agent,client,operations,functions,
  issued_at::text as issued,expires_at::text as expires from agent_grant`

function authorizeApproval(
  workspace: Workspace,
  person: string,
  { agent, operations, functions }: ToolScope & { agent: string },
  supported: ReadonlySet<string>,
) {
  const { tools } = configuredAgent(workspace, person, agent)
  if (workspace.policies('grant.decide', 'agent/' + agent).length) throw new Refusal('blocked')
  // Ask again rather than silently approving less than the person was shown.
  requireAccess(
    operations.every((op) => supported.has(op) && tools.operations.includes(op)) &&
      functions.every((fn) => tools.functions.includes(fn)),
  )
}

function decide(resource: string, supported: ReadonlySet<string>) {
  const choice = Type.Union([Type.Literal('approve'), Type.Literal('reject')])
  return operation({
    name: 'grant.decide',
    effect: 'write',
    input: object({ code, choice }),
    output: object({ grant: uuid, choice }),
    async authorize({ tx, workspace, person }, input) {
      const [found] = await rows(tx, request, selectRequest + ' where user_digest=$1 for update', [
        userDigest(input.code),
      ])
      // One answer for unknown, expired and someone else's, so a guess learns nothing.
      // The same person may continue, because a repeat of their request has a receipt.
      if (!found || found.expired || found.resource !== resource) throw new Refusal('stale')
      if (found.state !== 'pending' && found.person !== person) throw new Refusal('stale')
      // Anyone shown an unexpected code may refuse it. Only approval grants anything.
      if (input.choice === 'approve') authorizeApproval(workspace, person, found, supported)
      return { target: 'grant/' + found.id, found }
    },
    decision: ({ workspace, person }, input, { found }) => ({
      choice: input.choice,
      grant: found.id,
      client: found.client,
      endpoint: found.resource,
      person,
      agent: found.agent,
      operations: found.operations,
      functions: found.functions,
      expires: found.access_expires,
      revision: workspace.revision,
      warning:
        'Approve only a code you just requested yourself. Whoever holds the matching device can act for you within this scope until it expires or you revoke it.',
    }),
    async execute({ tx, person }, input, { found }) {
      if (found.state !== 'pending') throw new Refusal('stale')
      const approved = input.choice === 'approve'
      await tx.query('update device_request set state=$2,person=$3 where id=$1', [
        found.id,
        approved ? 'approved' : 'rejected',
        person,
      ])
      if (approved)
        await tx.query(
          `insert into agent_grant(id,person,agent,client,operations,functions,expires_at)
          select id,person,agent,client,operations,functions,access_expires_at
          from device_request where id=$1`,
          [found.id],
        )
      return { grant: found.id, choice: input.choice }
    },
  })
}

const list = operation({
  name: 'grant.list',
  effect: 'read',
  input: object({}),
  output: Type.Array(grant),
  authorize: ({ person }) => ({ target: 'person/' + person }),
  execute: ({ tx, person }) =>
    rows(
      tx,
      grant,
      selectGrant +
        ` where person=$1 and revoked_at is null and expires_at>clock_timestamp()
        order by issued_at,id`,
      [person],
    ),
})

const revoke = operation({
  name: 'grant.revoke',
  effect: 'write',
  exclusive: true,
  input: reference,
  output: reference,
  async authorize({ tx, workspace, person }, input) {
    const [found] = await rows(tx, grant, selectGrant + ' where id=$1 for update', [input.grant])
    requireAccess(
      found !== undefined && (person === found.person || workspace.inGroup(person, 'group/admins')),
    )
    return { target: 'grant/' + input.grant, found }
  },
  decision: (_call, _input, { found }) => ({ revoke: found }),
  async execute({ tx }, input) {
    const id = [input.grant]
    await tx.query(
      'update agent_grant set revoked_at=clock_timestamp() where id=$1 and revoked_at is null',
      id,
    )
    await tx.query(
      'update allowance set revoked_at=clock_timestamp() where agent_grant=$1 and revoked_at is null',
      id,
    )
    // Waiting requests notice now, instead of when someone next answers them.
    await tx.query(
      `insert into outbox(run,kind) select id,'wake' from run where agent_grant=$1 and state='waiting'`,
      id,
    )
    return input
  },
})

const lifetime = object({ seconds: Type.Integer({ minimum: 0 }) })

// The person may have lost access since approving. Do not leave a grant nobody received.
async function stillAllowed(tx: Tx, workspace: Workspace, identity: Delegation) {
  try {
    await delegate(tx, workspace, identity)
    return true
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    await tx.query(
      'update agent_grant set revoked_at=clock_timestamp() where id=$1 and revoked_at is null',
      [identity.grant],
    )
    return false
  }
}

async function issue(tx: Tx, workspace: Workspace, found: Static<typeof request>): Promise<Answer> {
  const { id, person, agent, resource } = found
  if (person === null) throw new Error('Missing person')
  const allowed = await stillAllowed(tx, workspace, { person, agent, grant: id })
  await audit(
    tx,
    {
      ...attribution(person, agent, id),
      trace: randomUUID(),
      operation: 'grant.issue',
      target: 'grant/' + id,
      revision: workspace.revision,
      run: null,
    },
    allowed ? 'ok' : 'forbidden',
  )
  if (!allowed) return refuse('access_denied')
  const token = 'dmcp_' + secret()
  await tx.query('insert into agent_token(digest,grant_id,resource) values ($1,$2,$3)', [
    digest(token),
    id,
    resource,
  ])
  await tx.query("update device_request set state='issued' where id=$1", [id])
  const { seconds } = await one(
    tx,
    lifetime,
    `select floor(extract(epoch from expires_at-clock_timestamp()))::int as seconds
    from agent_grant where id=$1`,
    [id],
  )
  return {
    status: 200,
    body: { access_token: token, token_type: 'Bearer', expires_in: seconds },
  }
}

async function prune(tx: Tx) {
  // Expired requests stay a while, so a late poll learns why it failed.
  await tx.query(`delete from device_request where id in (select id from device_request
    where expires_at<clock_timestamp()-interval '1 hour' for update skip locked)`)
  await tx.query(`delete from agent_token where digest in (select t.digest from agent_token t
    join agent_grant g on g.id=t.grant_id
    where g.expires_at<=clock_timestamp() or g.revoked_at is not null
    for update of t skip locked)`)
}

/** Run after the kernel and work migrations. */
export async function migrateDevices(pool: Pool) {
  const sql = await readFile(new URL('./device.sql', import.meta.url), 'utf8')
  await transaction(pool, async (tx) => {
    await tx.query(sql)
  })
}

/**
 * `resource` is the exact MCP endpoint, and `operations` everything an outside agent could be
 * allowed to call. Handlers throw only if the database is unavailable. The caller limits their rate
 * and passes what `resolve` returns to the registry, which checks current access on every call.
 */
export function devices(pool: Pool, resource: string, operations: readonly Operation[]) {
  const url = URL.parse(resource)
  if (!/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(resource) || url?.href !== resource)
    throw new Error('The MCP endpoint must be http://127.0.0.1:PORT/mcp')
  const verification = new URL('/device', url).href
  const supported: ReadonlySet<string> = new Set(
    operations.filter((op) => op.delegation && !op.human).map((op) => op.name),
  )

  return {
    operations: [decide(resource, supported), list, revoke],

    async begin(input: URLSearchParams): Promise<Answer> {
      if (!exact(input, ['client_id', 'resource', 'scope'])) return refuse('invalid_request')
      if (input.get('client_id') !== clientId) return refuse('invalid_client')
      if (input.get('resource') !== resource) return refuse('invalid_target')
      const scope = parseScope(input.get('scope') ?? '', supported)
      if (!scope) return refuse('invalid_scope')
      const device = secret()
      const user = Array.from({ length: 12 }, () => letters[randomInt(letters.length)]).join('')
      await transaction(pool, async (tx) => {
        await prune(tx)
        await tx.query(
          `insert into device_request(id,device_digest,user_digest,client,resource,agent,
            operations,functions,access_expires_at,expires_at)
          values ($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()+interval '1 hour',
            clock_timestamp()+interval '10 minutes')`,
          [
            randomUUID(),
            digest(device),
            userDigest(user),
            clientId,
            resource,
            scope.agent,
            scope.operations,
            scope.functions,
          ],
        )
      })
      return {
        status: 200,
        body: {
          device_code: device,
          user_code: user.replace(/^(.{4})(.{4})/, '$1-$2-'),
          verification_uri: verification,
          expires_in: 600,
          interval: 5,
        },
      }
    },

    async poll(input: URLSearchParams): Promise<Answer> {
      const types = input.getAll('grant_type')
      if (types.length === 1 && types[0] !== grantType) return refuse('unsupported_grant_type')
      if (!exact(input, ['grant_type', 'client_id', 'device_code', 'resource']))
        return refuse('invalid_request')
      if (input.get('client_id') !== clientId) return refuse('invalid_client')
      if (input.get('resource') !== resource) return refuse('invalid_target')
      const device = digest(input.get('device_code') ?? '')
      return transaction(pool, async (tx) => {
        // Same lock order as a decision: workspace, then request.
        const workspace = await currentWorkspace(tx)
        const [found] = await rows(
          tx,
          request,
          selectRequest + ' where device_digest=$1 and client=$2 and resource=$3 for update',
          [device, clientId, resource],
        )
        if (!found || found.state === 'issued') return refuse('invalid_grant')
        if (found.expired) return refuse('expired_token')
        await tx.query(
          `update device_request set polled_at=clock_timestamp(),
            poll_seconds=poll_seconds+$2 where id=$1`,
          [found.id, found.early ? 5 : 0],
        )
        if (found.early) return refuse('slow_down')
        if (found.state === 'pending') return refuse('authorization_pending')
        if (found.state === 'rejected') return refuse('access_denied')
        return issue(tx, workspace, found)
      })
    },

    /** Null unless the token is live. Not a session: only delegated operations accept it. */
    async resolve(token: string): Promise<Delegation | null> {
      if (!tokenPattern.test(token)) return null
      const [found] = await transaction(pool, (tx) =>
        rows(
          tx,
          object({ person: name, agent: name, grant: uuid }),
          `select g.person,g.agent,g.id as grant from agent_token t
          join agent_grant g on g.id=t.grant_id
          where t.digest=$1 and t.resource=$2 and g.revoked_at is null
            and g.expires_at>clock_timestamp()`,
          [digest(token), resource],
        ),
      )
      return found ?? null
    },
  }
}
