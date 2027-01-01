import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test, type TestContext } from 'node:test'
import {
  migrate,
  object,
  operation,
  Pool,
  registry,
  transaction,
  Type,
  type Delegation,
  type Session,
} from '@dipper/kernel'
import { migrateWork, operations as workOperations, suspendWork } from '@dipper/work'
import { delegated } from '../../../test/support/agent.ts'
import { field, id, until } from '../../../test/support/flow.ts'
import { postgres } from '../../../test/support/postgres.ts'
import { request } from '../../../test/support/workspace.ts'
import { devices, migrateDevices } from '../src/device.ts'

const endpoint = 'http://127.0.0.1:4100/mcp'
const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code'
const scope = 'agent:helper op:note.read op:note.write fn:refund_order'
const session = (userId: string): Session => ({ userId, sessionId: userId + '-session' })
const maya = session('maya')
const sam = session('sam')
const leo = session('leo')
const admin = session('admin')

let db: Awaited<ReturnType<typeof postgres>>
before(async () => {
  db = await postgres()
})
after(() => db.close())

const note = (name: string, options: { delegation?: 'operation'; human?: true } = {}) =>
  operation({
    name,
    effect: 'read',
    input: object({}),
    output: object({ person: Type.String() }),
    ...(options.delegation && { delegation: options.delegation }),
    ...(options.human && { decision: () => ({}) }),
    authorize: () => ({ target: 'workspace/current' }),
    execute: ({ person }) => ({ person }),
  })
const notes = [
  note('note.read', { delegation: 'operation' }),
  note('note.write', { delegation: 'operation' }),
  note('note.other', { delegation: 'operation' }),
  note('note.private'),
  note('note.decide', { delegation: 'operation', human: true }),
]

const tools = {
  operations: ['note.read', 'note.write', 'note.private', 'note.decide'],
  functions: ['refund_order'],
}
const definitions = (over: { tools?: object; allows?: object[]; extra?: object[] } = {}) => [
  { kind: 'group', name: 'admins', members: ['person/admin'], allows: [] },
  {
    kind: 'group',
    name: 'support',
    members: ['person/maya', 'person/sam'],
    allows: over.allows ?? [{ may: ['agent.use'], on: ['agent/helper'] }],
  },
  {
    kind: 'agent',
    name: 'helper',
    instructions: 'Help.',
    model: 'default',
    tools: over.tools ?? tools,
  },
  ...(over.extra ?? []),
]
const block = (on: string, applies: string) => ({
  kind: 'policy',
  name: 'stop',
  applies_to: [applies],
  on: [on],
  rule: { block: true },
})

async function setup(t: TestContext) {
  const url = new URL(db.url)
  const root = new Pool({ connectionString: db.url })
  url.pathname = '/t' + randomUUID().replaceAll('-', '')
  await root.query('create database ' + url.pathname.slice(1))
  await root.end()
  const pool = new Pool({ connectionString: url.href })
  t.after(() => pool.end())
  await migrate(pool)
  await migrateWork(pool)
  const oauth = devices(pool, endpoint, notes)
  await migrateDevices(pool)
  await migrateDevices(pool)
  await pool.query(`insert into person(name,identity_id)
    values ('maya','maya'),('sam','sam'),('leo','leo'),('admin','admin')`)
  await pool.query('insert into workspace(revision,definitions) values ($1,$2)', [
    'a'.repeat(40),
    JSON.stringify(definitions()),
  ])
  const invoke = registry(pool, [...notes, ...oauth.operations])

  const change = (next: object[], revision = 'b') =>
    pool.query('update workspace set definitions=$1,revision=$2', [
      JSON.stringify(next),
      revision.repeat(40),
    ])
  const begin = async (wanted = scope) => {
    const { status, body } = await oauth.begin(
      new URLSearchParams({ client_id: 'dipper-mcp', resource: endpoint, scope: wanted }),
    )
    assert.equal(status, 200, JSON.stringify(body))
    return { device: id(body, 'device_code'), code: id(body, 'user_code'), body }
  }
  const poll = (device: string) =>
    oauth.poll(
      new URLSearchParams({
        grant_type: deviceGrant,
        client_id: 'dipper-mcp',
        device_code: device,
        resource: endpoint,
      }),
    )
  // Stands in for a client that waited as long as it was told to.
  const wait = () =>
    pool.query("update device_request set polled_at=polled_at-poll_seconds*interval '1 second'")
  const ask = async (who: Session, op: string, input: unknown, key?: string) => {
    const reply = await invoke(who, op, input, key ? { key } : {})
    assert.ok(!reply.ok && reply.challenge, JSON.stringify(reply))
    return reply.challenge
  }
  const answer = (who: Session, op: string, input: unknown, nonce: string, key?: string) =>
    invoke(who, op, input, { proof: { nonce, verified: true }, ...(key && { key }) })
  const confirm = async (who: Session, op: string, input: unknown) =>
    answer(who, op, input, (await ask(who, op, input)).nonce)
  const authorize = async (who = maya) => {
    const started = await begin()
    const decided = await confirm(who, 'grant.decide', { code: started.code, choice: 'approve' })
    assert.ok(decided.ok, JSON.stringify(decided))
    return { ...started, grant: id(decided.result, 'grant') }
  }
  const connect = async (who = maya) => {
    const started = await authorize(who)
    const { status, body } = await poll(started.device)
    assert.equal(status, 200, JSON.stringify(body))
    return { ...started, token: id(body, 'access_token'), body }
  }
  // Exact, because a partial comparison with an empty list accepts any list.
  const grants = async (who: Session) => {
    const reply = await invoke(who, 'grant.list', {})
    assert.ok(reply.ok && Array.isArray(reply.result))
    return reply.result.map((item) => id(item, 'grant'))
  }
  const count = async (table: string) => (await pool.query('select 1 from ' + table)).rowCount
  return {
    ...{ pool, oauth, invoke, change, begin, poll, wait, ask, answer, confirm, authorize, connect },
    ...{ count, grants },
  }
}

function failed(reply: { status: number; body: object }, error: string) {
  assert.deepEqual(reply, { status: 400, body: { error } })
}

test('a person approves exactly what they saw, and one poll receives one narrow token', async (t) => {
  const f = await setup(t)
  const { device, code, body } = await f.begin()
  assert.partialDeepStrictEqual(body, {
    verification_uri: 'http://127.0.0.1:4100/device',
    expires_in: 600,
    interval: 5,
  })
  assert.match(code, /^[B-Z]{4}-[B-Z]{4}-[B-Z]{4}$/)
  failed(await f.poll(device), 'authorization_pending')

  const input = { code: code.toLowerCase().replaceAll('-', ''), choice: 'approve' }
  const { nonce, summary } = await f.ask(maya, 'grant.decide', input)
  assert.partialDeepStrictEqual(summary, {
    choice: 'approve',
    client: 'dipper-mcp',
    endpoint,
    person: 'maya',
    agent: 'helper',
    operations: ['note.read', 'note.write'],
    functions: ['refund_order'],
    revision: 'a'.repeat(40),
  })
  const shown = Date.parse(id(summary, 'expires'))
  assert.ok(Math.abs(shown - Date.now() - 3600_000) < 60_000)
  assert.equal(await f.count('agent_grant'), 0)
  const decided = await f.answer(maya, 'grant.decide', input, nonce)
  assert.ok(decided.ok)
  const grant = id(decided.result, 'grant')

  await f.wait()
  const polls = await Promise.all(Array.from({ length: 8 }, () => f.poll(device)))
  const issued = polls.filter((p) => p.status === 200)
  assert.equal(issued.length, 1)
  assert.equal(await f.count('agent_token'), 1)
  const token = id(issued[0]?.body, 'access_token')
  const seconds = field(issued[0]?.body, 'expires_in')
  assert.ok(typeof seconds === 'number' && seconds > 3500 && seconds <= 3600)
  assert.equal(field(issued[0]?.body, 'token_type'), 'Bearer')
  await f.wait()
  failed(await f.poll(device), 'invalid_grant')

  const identity = await f.oauth.resolve(token)
  assert.deepEqual(identity, { person: 'maya', agent: 'helper', grant })
  assert.ok((await f.invoke(identity, 'note.read', {})).ok)
  assert.partialDeepStrictEqual(await f.invoke(identity, 'note.other', {}), { code: 'forbidden' })
  const listed = await f.invoke(maya, 'grant.list', {})
  assert.partialDeepStrictEqual(listed, {
    result: [{ grant, agent: 'helper', client: 'dipper-mcp', person: 'maya' }],
  })
  assert.deepEqual(await f.grants(maya), [grant])
  assert.deepEqual(await f.grants(sam), [])

  // Nothing stored or listed can be used to poll, approve or call.
  const tables = ['device_request', 'agent_token', 'agent_grant', 'audit_event', 'receipt']
  let stored = JSON.stringify(listed)
  for (const table of tables)
    stored += JSON.stringify((await f.pool.query(`select x::text from ${table} x`)).rows)
  for (const secret of [device, code, input.code, token]) {
    assert.ok(!stored.includes(secret))
    assert.ok(!stored.includes(Buffer.from(secret).toString('hex')))
  }
  const events = await f.pool.query(
    'select operation,actor,represented,outcome,grant_id from audit_event where target=$1 order by id',
    ['grant/' + grant],
  )
  assert.partialDeepStrictEqual(events.rows, [
    { operation: 'grant.decide', actor: 'person/maya', outcome: 'presence_required' },
    { operation: 'grant.decide', actor: 'person/maya', outcome: 'ok' },
    {
      operation: 'grant.issue',
      actor: 'agent/helper',
      represented: 'person/maya',
      grant_id: grant,
    },
  ])
})

test('polling too soon slows the client down, even after approval', async (t) => {
  const f = await setup(t)
  const { device, code } = await f.begin()
  failed(await f.poll(device), 'authorization_pending')
  failed(await f.poll(device), 'slow_down')
  const behind = (seconds: number) =>
    f.pool.query("update device_request set polled_at=clock_timestamp()-$1*interval '1 second'", [
      seconds,
    ])
  // The first warning raised five seconds to ten, the next to fifteen.
  await behind(8)
  failed(await f.poll(device), 'slow_down')
  await behind(16)
  failed(await f.poll(device), 'authorization_pending')
  assert.ok((await f.confirm(maya, 'grant.decide', { code, choice: 'approve' })).ok)
  failed(await f.poll(device), 'slow_down')
  assert.equal(await f.count('agent_token'), 0)
  await f.wait()
  assert.equal((await f.poll(device)).status, 200)
})

test('requests outside the exact protocol create nothing', async (t) => {
  const f = await setup(t)
  const start = { client_id: 'dipper-mcp', resource: endpoint, scope }
  const begin = (over: Record<string, string>, more = '') =>
    f.oauth.begin(new URLSearchParams(String(new URLSearchParams({ ...start, ...over })) + more))
  const invalid: [string, Record<string, string>, string?][] = [
    ['invalid_request', { extra: '1' }],
    ['invalid_request', {}, '&scope=agent%3Ahelper'],
    ['invalid_request', {}, '&client_id=dipper-mcp'],
    ['invalid_client', { client_id: 'other' }],
    ['invalid_target', { resource: endpoint + '/' }],
    ['invalid_target', { resource: 'http://localhost:4100/mcp' }],
    ...[
      '',
      'agent:helper',
      'op:note.read',
      'agent:helper agent:other op:note.read',
      'agent:helper op:note.read op:note.read',
      'agent:helper  op:note.read',
      'agent:helper op:note.read ',
      'agent:helper op:note.read profile',
      'agent:Helper op:note.read',
      'agent:helper op:note.read fn:Bad',
      'agent:helper op:note.read\n',
      'agent:helper op:*',
      // Never delegated, for people only, or not an operation.
      'agent:helper op:note.private',
      'agent:helper op:note.decide',
      'agent:helper op:grant.decide',
      'agent:helper op:note.missing',
    ].map((wanted): [string, Record<string, string>] => ['invalid_scope', { scope: wanted }]),
  ]
  for (const [error, over, more] of invalid) failed(await begin(over, more), error)
  failed(await f.oauth.begin(new URLSearchParams()), 'invalid_request')
  const missing = new URLSearchParams({ client_id: 'dipper-mcp', resource: endpoint, state: 'x' })
  failed(await f.oauth.begin(missing), 'invalid_request')
  assert.equal(await f.count('device_request'), 0)

  const { device } = await f.begin()
  const params = {
    grant_type: deviceGrant,
    client_id: 'dipper-mcp',
    device_code: device,
    resource: endpoint,
  }
  const poll = (over: Record<string, string>, more = '') =>
    f.oauth.poll(new URLSearchParams(String(new URLSearchParams({ ...params, ...over })) + more))
  failed(await poll({ grant_type: 'refresh_token' }), 'unsupported_grant_type')
  failed(await poll({ client_id: 'other' }), 'invalid_client')
  failed(await poll({ resource: 'http://127.0.0.1:4101/mcp' }), 'invalid_target')
  failed(await poll({ device_code: 'guess' }), 'invalid_grant')
  failed(await poll({ scope }), 'invalid_request')
  failed(await poll({}, '&device_code=' + device), 'invalid_request')
  failed(await poll({}, '&grant_type=' + encodeURIComponent(deviceGrant)), 'invalid_request')
  failed(await poll({}), 'authorization_pending')
  for (const wrong of ['https://127.0.0.1:4100/mcp', 'http://127.0.0.1/mcp', endpoint + '?a'])
    assert.throws(() => devices(f.pool, wrong, notes))
})

test('nobody can approve more than they and the agent may do now', async (t) => {
  const f = await setup(t)
  const { device, code } = await f.begin()
  const input = { code, choice: 'approve' }
  const denied = async (who: Session | Delegation, reason: string) =>
    assert.partialDeepStrictEqual(await f.invoke(who, 'grant.decide', input), { code: reason })
  await denied(leo, 'forbidden')
  await denied({ person: 'maya', agent: 'helper', grant: null }, 'forbidden')

  const cases: [string, object[]][] = [
    ['forbidden', definitions({ allows: [] })],
    ['forbidden', definitions({ tools: { ...tools, operations: ['note.read'] } })],
    ['forbidden', definitions({ tools: { ...tools, functions: [] } })],
    ['blocked', definitions({ extra: [block('agent/helper', 'agent.use')] })],
    ['blocked', definitions({ extra: [block('agent/helper', 'grant.decide')] })],
  ]
  for (const [reason, next] of cases) {
    // Even with proof already shown: access is checked again when it is used.
    await f.change(definitions(), 'a')
    const { nonce } = await f.ask(maya, 'grant.decide', input)
    await f.change(next, 'a')
    assert.partialDeepStrictEqual(await f.answer(maya, 'grant.decide', input, nonce), {
      code: reason,
    })
  }
  await f.change(definitions({ allows: [] }))
  await denied(maya, 'forbidden')
  // An operation the server no longer delegates cannot be approved either.
  await f.change(definitions(), 'a')
  const reduced = notes.filter((op) => op.name !== 'note.write')
  const later = registry(f.pool, devices(f.pool, endpoint, reduced).operations)
  assert.partialDeepStrictEqual(await later(maya, 'grant.decide', input), { code: 'forbidden' })
  const elsewhere = devices(f.pool, 'http://127.0.0.1:4101/mcp', notes).operations
  assert.partialDeepStrictEqual(await registry(f.pool, elsewhere)(maya, 'grant.decide', input), {
    code: 'stale',
  })
  assert.equal(await f.count('agent_grant'), 0)
  await f.wait()
  failed(await f.poll(device), 'authorization_pending')
})

test('proof covers one code, one choice, one session and one workspace version', async (t) => {
  const f = await setup(t)
  const first = await f.begin()
  const second = await f.begin()
  const input = { code: first.code, choice: 'approve' }
  const { nonce } = await f.ask(maya, 'grant.decide', input)
  const wrong = async (who: Session, value: object) =>
    assert.partialDeepStrictEqual(await f.answer(who, 'grant.decide', value, nonce), {
      code: 'presence_failed',
    })
  await wrong(maya, { ...input, code: second.code })
  await wrong(maya, { ...input, choice: 'reject' })
  await wrong(sam, input)
  await wrong({ ...maya, sessionId: 'another' }, input)
  await f.change(definitions())
  await wrong(maya, input)
  assert.equal(await f.count('agent_grant'), 0)
})

test('racing decisions settle once, and only the person who decided can repeat it', async (t) => {
  const f = await setup(t)
  const { device, code } = await f.begin()
  const input = { code, choice: 'approve' }
  const people = [maya, sam, admin]
  const nonces = await Promise.all(people.map((who) => f.ask(who, 'grant.decide', input, 'once')))
  const replies = await Promise.all(
    people.map((who, i) => f.answer(who, 'grant.decide', input, nonces[i]?.nonce ?? '', 'once')),
  )
  assert.equal(replies.filter((r) => r.ok).length, 1)
  assert.equal(replies.filter((r) => !r.ok && r.code === 'stale').length, 2)
  assert.equal(await f.count('agent_grant'), 1)
  const winner = people[replies.findIndex((r) => r.ok)] ?? assert.fail()
  const loser = people[replies.findIndex((r) => !r.ok)] ?? assert.fail()
  const again = await f.invoke(winner, 'grant.decide', input, { key: 'once' })
  assert.partialDeepStrictEqual(again, { ok: true, result: { choice: 'approve' } })
  assert.partialDeepStrictEqual(await f.invoke(loser, 'grant.decide', input), { code: 'stale' })
  const reversal = await f.confirm(winner, 'grant.decide', { code, choice: 'reject' })
  assert.partialDeepStrictEqual(reversal, { code: 'stale' })
  const identity = await f.oauth.resolve(id((await f.poll(device)).body, 'access_token'))
  assert.equal(identity?.person, winner.userId)
})

test('an approval waits for a rejection in progress and cannot override it', async (t) => {
  const f = await setup(t)
  const { device, code } = await f.begin()
  const input = { code, choice: 'approve' }
  const { nonce } = await f.ask(maya, 'grant.decide', input)
  const approval = await transaction(f.pool, async (tx) => {
    await tx.query("update device_request set state='rejected',person='sam'")
    const running = f.answer(maya, 'grant.decide', input, nonce)
    await until(
      async () =>
        (
          await f.pool.query(`select 1 from pg_stat_activity
            where datname=current_database() and wait_event_type='Lock'`)
        ).rowCount,
      (waiting) => waiting === 1,
    )
    return { running }
  })
  assert.partialDeepStrictEqual(await approval.running, { code: 'stale' })
  assert.equal(await f.count('agent_grant'), 0)
  failed(await f.poll(device), 'access_denied')
})

test('a rejected or expired code never yields a token', async (t) => {
  const f = await setup(t)
  const refused = await f.begin()
  // Someone without access to the agent can still turn an unexpected code away.
  assert.ok((await f.confirm(leo, 'grant.decide', { code: refused.code, choice: 'reject' })).ok)
  failed(await f.poll(refused.device), 'access_denied')

  const late = await f.begin()
  const approved = await f.authorize()
  await f.pool.query('update device_request set expires_at=clock_timestamp()')
  for (const { device } of [late, approved]) failed(await f.poll(device), 'expired_token')
  for (const code of [late.code, 'BBBB-BBBB-BBBB'])
    assert.partialDeepStrictEqual(
      await f.invoke(maya, 'grant.decide', { code, choice: 'approve' }),
      { code: 'stale' },
    )
  assert.equal(await f.count('agent_token'), 0)
  await f.pool.query("update device_request set expires_at=expires_at-interval '2 hours'")
  await f.begin()
  assert.equal(await f.count('device_request'), 1)
})

test('access lost between approval and the poll stops the token', async (t) => {
  const f = await setup(t)
  const suspended = await f.authorize()
  await transaction(f.pool, (tx) => suspendWork(tx, 'maya'))
  failed(await f.poll(suspended.device), 'access_denied')

  const revoked = await f.authorize()
  assert.ok((await f.confirm(maya, 'grant.revoke', { grant: revoked.grant })).ok)
  failed(await f.poll(revoked.device), 'access_denied')

  const removed = await f.authorize()
  await f.change(definitions({ allows: [] }))
  failed(await f.poll(removed.device), 'access_denied')
  // Restoring access does not revive an approval that was already refused.
  await f.change(definitions())
  await f.wait()
  failed(await f.poll(removed.device), 'access_denied')
  assert.equal(await f.count('agent_token'), 0)
  assert.deepEqual(await f.grants(maya), [])
})

test('a token ends with its grant and works only at its own endpoint', async (t) => {
  const f = await setup(t)
  const first = await f.connect()
  const second = await f.connect()
  const theirs = await f.connect(sam)
  assert.equal(await devices(f.pool, 'http://127.0.0.1:4101/mcp', notes).resolve(first.token), null)
  for (const wrong of ['', first.device, first.grant, first.token + 'a', first.token.slice(5)])
    assert.equal(await f.oauth.resolve(wrong), null)

  const identity = await f.oauth.resolve(first.token)
  const input = { grant: first.grant }
  for (const who of [sam, identity])
    assert.partialDeepStrictEqual(await f.invoke(who, 'grant.revoke', input), { code: 'forbidden' })
  assert.partialDeepStrictEqual(await f.invoke(identity, 'grant.list', {}), { code: 'forbidden' })
  assert.partialDeepStrictEqual(await f.invoke(maya, 'grant.revoke', { grant: randomUUID() }), {
    code: 'forbidden',
  })
  assert.ok(await f.oauth.resolve(first.token))
  assert.ok((await f.confirm(maya, 'grant.revoke', input)).ok)
  assert.equal(await f.oauth.resolve(first.token), null)
  // A call that resolved just before the revocation is stopped by the registry.
  assert.partialDeepStrictEqual(await f.invoke(identity, 'note.read', {}), { code: 'forbidden' })
  assert.ok(await f.oauth.resolve(second.token))
  assert.deepEqual(await f.grants(maya), [second.grant])
  assert.ok((await f.confirm(admin, 'grant.revoke', { grant: theirs.grant })).ok)
  assert.equal(await f.oauth.resolve(theirs.token), null)

  await f.pool.query('update agent_grant set expires_at=clock_timestamp() where id=$1', [
    second.grant,
  ])
  assert.equal(await f.oauth.resolve(second.token), null)
  assert.deepEqual(await f.grants(maya), [])
  await f.begin()
  assert.equal(await f.count('agent_token'), 0)
  assert.equal(await f.count('agent_grant'), 3)
})

test('revoking a grant ends its waiting request on a running server and leaves others', async (t) => {
  const f = await delegated()
  t.after(f.close)
  const { pool } = f.app
  const work = workOperations(new Map(Object.entries(f.accounts)), true)
  const oauth = devices(pool, endpoint, work)
  await migrateDevices(pool)
  const invoke = registry(pool, oauth.operations)
  const found = await pool.query<{ identity_id: string }>(
    "select identity_id from person where name='maya'",
  )
  const person = session(found.rows[0]?.identity_id ?? '')
  const confirm = async (op: string, input: unknown) => {
    const asked = await invoke(person, op, input)
    assert.ok(!asked.ok && asked.challenge, JSON.stringify(asked))
    const { nonce } = asked.challenge
    const reply = await invoke(person, op, input, { proof: { nonce, verified: true } })
    assert.ok(reply.ok, JSON.stringify(reply))
  }
  const connect = async () => {
    const { body } = await oauth.begin(
      new URLSearchParams({
        client_id: 'dipper-mcp',
        resource: endpoint,
        scope: 'agent:helper op:run.start op:run.show fn:refund_order',
      }),
    )
    await confirm('grant.decide', { code: id(body, 'user_code'), choice: 'approve' })
    const issued = await oauth.poll(
      new URLSearchParams({
        grant_type: deviceGrant,
        client_id: 'dipper-mcp',
        device_code: id(body, 'device_code'),
        resource: endpoint,
      }),
    )
    return (await oauth.resolve(id(issued.body, 'access_token'))) ?? assert.fail()
  }
  const revoked = await connect()
  const kept = await connect()
  const stopped = await f.agentStart(request(), undefined, revoked)
  const other = await f.agentStart(request(4000, '1043'), undefined, kept)
  await f.pending(stopped, 'maya')
  await f.pending(other, 'maya')
  // The answer to an earlier question must not outlive the sign-in it was given to.
  await pool.query(
    `insert into allowance(id,owner,agent,agent_grant,action,connection,account,endpoint,created_from,revision)
    select $1,'maya','helper',$2,'test.refund','connection/shop','sandbox','fingerprint',id,work_revision
    from run where id=$3`,
    [randomUUID(), revoked.grant, stopped],
  )
  await confirm('grant.revoke', { grant: revoked.grant })
  assert.partialDeepStrictEqual(await f.wait(stopped, 'failed'), {
    action: 'did_not_happen',
    reason: 'forbidden',
    attempts: 0,
  })
  assert.partialDeepStrictEqual(await f.show(other), { state: 'waiting' })
  const live = await pool.query('select 1 from allowance where revoked_at is null')
  assert.equal(live.rowCount, 0)
  assert.equal(f.receiver.attempts.length, 0)
})
