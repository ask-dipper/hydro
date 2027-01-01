import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { text } from 'node:stream/consumers'
import { test, type TestContext } from 'node:test'
import { connect } from '../packages/mcp/test/client.ts'
import {
  catalog,
  migrate,
  name,
  object,
  one,
  outsideRead,
  Pool,
  Refusal,
  registry,
  requireAccess,
  Type,
  type RequestOptions,
} from '../packages/kernel/src/index.ts'
import { conversations, migrateConversations } from '../packages/conversation/src/index.ts'
import { identity } from '../packages/identity/src/index.ts'
import { devices, migrateDevices } from '../packages/server/src/device.ts'
import { api } from '../packages/server/src/http.ts'
import { migrateWork } from '../packages/work/src/index.ts'
import type { ModelRequest } from '../packages/model/src/index.ts'
import { field, id, until } from './support/flow.ts'
import { form } from './support/mcp.ts'
import { postgres } from './support/postgres.ts'

const answer = 'revenue-is-81726'
const publication = object({ stamp: Type.String() })
const definitions = (functions = ['sales']) =>
  JSON.stringify([
    {
      kind: 'group',
      name: 'staff',
      members: ['person/maya'],
      allows: [
        { may: ['agent.use'], on: ['agent/helper'] },
        { may: ['metric.query'], on: ['function/sales'] },
      ],
    },
    {
      kind: 'agent',
      name: 'helper',
      instructions: 'Help.',
      model: 'default',
      tools: { operations: ['metric.query'], functions },
    },
  ])

// Everything but the model and the query server is real. The test takes each
// step itself, in place of the durable workflow.
async function setup(t: TestContext) {
  const db = await postgres()
  const pool = new Pool({ connectionString: db.url })
  t.after(async () => {
    await pool.end()
    await db.close()
  })
  await migrate(pool)
  await migrateWork(pool)
  await migrateDevices(pool)
  await migrateConversations(pool)
  await pool.query(`create table fixture_publication(stamp text);
    insert into fixture_publication values('v1');
    create table query_link(trace uuid, stamp text);
    insert into person(name,identity_id) values('maya','maya')`)
  await pool.query('insert into workspace(revision,definitions) values($1,$2)', [
    'a'.repeat(40),
    definitions(),
  ])
  const source = { reads: 0, during: async () => {}, evidence: async () => {} }
  const metrics = [
    outsideRead({
      name: 'metric.query',
      delegation: 'function',
      input: object({ metric: name }),
      output: object({ value: Type.String() }),
      async authorize({ tx, workspace, person }, { metric }) {
        const target = 'function/' + metric
        requireAccess(workspace.allows(person, 'metric.query', target))
        const { stamp } = await one(tx, publication, 'select stamp from fixture_publication')
        return { target, readStamp: stamp }
      },
      async read() {
        source.reads++
        await source.during()
        return { value: answer }
      },
      async disclosed({ tx, trace }, _input, { readStamp }) {
        await tx.query('insert into query_link values($1,$2)', [trace, readStamp])
        await source.evidence()
      },
    }),
  ]
  const operations = catalog(metrics)

  const requests: ModelRequest[] = []
  const usage = { input: 1, cached: 0, output: 1, cost: null }
  const model = {
    provider: 'test',
    model: 'scripted',
    // Asks for the metric after a person speaks, and otherwise finishes.
    generate: async (request: ModelRequest) => {
      requests.push(request)
      const asked = request.messages.at(-1)?.role === 'user'
      const calls = asked
        ? [{ id: 'call' + requests.length, name: 'metric_query', args: { metric: 'sales' } }]
        : []
      return { text: 'Checking.', calls, native: '', usage, model: 'scripted', provider: 'test' }
    },
  }
  const host = (own = pool) => conversations(own, operations, new Map([['default', model]]))
  const turns = host()
  const chat = async (op: string, input: unknown) => {
    const invoke = registry(pool, turns.operations)
    const reply = await invoke({ userId: 'maya', sessionId: 'session' }, op, input)
    assert.ok(reply.ok, JSON.stringify(reply))
    return reply.result
  }
  // Leaves the turn with the model's request for a metric not yet sent.
  const ask = async () => {
    const ref = await chat('conversation.start', { agent: 'helper', message: 'Sales?' })
    const turn = id(ref, 'turn')
    assert.deepEqual(await turns.advance(turn), { done: false, wakeAt: 0 })
    assert.equal(requests.length, 1)
    return { conversation: id(ref, 'conversation'), turn }
  }
  const finish = async (turn: string) => {
    for (let step = 0; step < 8; step++) if ((await turns.advance(turn)).done) return
    assert.fail('The turn did not finish')
  }
  const all = async (sql: string) => (await pool.query<Record<string, unknown>>(sql)).rows
  const events = async () =>
    (await all("select outcome from audit_event where operation='metric.query' order by id")).map(
      (row) => row['outcome'],
    )
  const messages = () => all("select content from conversation_message where kind='tool'")
  const links = () => all('select * from query_link')
  const blocked = () =>
    until(
      () =>
        all(`select 1 from pg_stat_activity where datname=current_database()
          and wait_event_type='Lock'`),
      (rows) => rows.length === 1,
    )
  return {
    ...{ db, pool, source, metrics, operations, requests, host, turns, chat, ask, finish },
    ...{ all, events, messages, links, blocked },
  }
}

type Fixture = Awaited<ReturnType<typeof setup>>

test('a built-in agent reads outside every lock, and the answer is saved once with its evidence', async (t) => {
  const f = await setup(t)
  const { turn } = await f.ask()
  f.source.during = async () => {
    const tx = await f.pool.connect()
    try {
      await tx.query('begin')
      for (const table of ['workspace', 'person', 'conversation', 'conversation_turn'])
        await tx.query(`select 1 from ${table} for update nowait`)
      const open = await tx.query(`select 1 from pg_stat_activity
        where datname=current_database() and pid<>pg_backend_pid()
        and state like 'idle in transaction%'`)
      assert.equal(open.rowCount, 0)
      await tx.query('rollback')
    } finally {
      tx.release()
    }
  }
  await f.finish(turn)
  assert.equal(f.source.reads, 1)
  assert.ok(JSON.stringify(f.requests[1]?.messages.at(-1)).includes(answer))
  const [tool] = await f.all('select trace,outcome from conversation_tool')
  assert.equal(tool?.['outcome'], 'ok')
  assert.deepEqual(await f.links(), [{ trace: tool['trace'], stamp: 'v1' }])
  const actor = { trace: tool['trace'], actor: 'agent/helper', represented: 'person/maya' }
  assert.deepEqual(
    await f.all(`select trace,actor,represented,outcome from audit_event
      where operation='metric.query' order by id`),
    [
      { ...actor, outcome: 'reading' },
      { ...actor, outcome: 'ok' },
    ],
  )
})

test('a correction during the read replaces the answer before the model sees it', async (t) => {
  const f = await setup(t)
  const { conversation, turn } = await f.ask()
  f.source.during = async () => {
    await f.chat('conversation.message', { conversation, message: 'I meant costs.' })
    f.source.during = async () => {}
  }
  assert.deepEqual(await f.turns.advance(turn), { done: false, wakeAt: 0 })
  assert.deepEqual(await f.events(), ['reading', 'stale'])
  assert.deepEqual([await f.messages(), await f.links()], [[], []])
  await f.turns.advance(turn)
  const sent = JSON.stringify(f.requests[1])
  assert.ok(sent.includes('I meant costs.') && sent.includes('superseded'))
  assert.ok(!sent.includes(answer))
  await f.finish(turn)
  assert.deepEqual(await f.events(), ['reading', 'stale', 'reading', 'ok'])
})

test('a turn that stopped, closed or lost access during the read learns nothing', async (t) => {
  const revoke = (f: Fixture) =>
    f.pool.query('update workspace set definitions=$1', [definitions([])])
  const cases: [string, string, (f: Fixture, ref: object) => Promise<unknown>][] = [
    ['stopped', 'stale', (f, ref) => f.chat('conversation.stop', ref)],
    ['conversation_closed', 'conversation_closed', revoke],
    [
      'conversation_closed',
      'conversation_closed',
      // Closing is permanent, even if the same access is restored before the answer.
      (f) => f.pool.query('update conversation set closed=true'),
    ],
    ['forbidden', 'forbidden', (f) => f.pool.query('update person set active=false')],
  ]
  for (const [reason, code, change] of cases) {
    const f = await setup(t)
    const ref = await f.ask()
    f.source.during = async () => {
      await change(f, ref)
    }
    assert.deepEqual(await f.turns.advance(ref.turn), { done: false, wakeAt: 0 })
    assert.deepEqual(await f.events(), ['reading', code])
    assert.deepEqual(await f.turns.advance(ref.turn), { done: true })
    const [turn] = await f.all('select state,reason from conversation_turn')
    if (reason !== 'stopped') assert.equal(turn?.['reason'], reason)
    const messages = await f.messages()
    assert.equal(messages.length, 1)
    assert.ok(!JSON.stringify(messages).includes(answer))
    assert.equal(f.requests.length, 1)
    assert.deepEqual(await f.links(), [])
  }
})

test('a correction, stop or lost access after choosing the tool prevents the read', async (t) => {
  for (const change of ['message', 'stop', 'suspend'] as const) {
    const f = await setup(t)
    const { conversation, turn } = await f.ask()
    // The step commits its choice on one connection. The read starts on the next.
    const own = new Pool({ connectionString: f.db.url })
    try {
      const connect = own.connect.bind(own)
      let connections = 0
      t.mock.method(own, 'connect', async (...args: unknown[]) => {
        // Diagnostics use the callback form. Transactions do not.
        if (!args.length && ++connections === 2) {
          if (change === 'stop') await f.chat('conversation.stop', { conversation, turn })
          else if (change === 'message')
            await f.chat('conversation.message', { conversation, message: 'Wait.' })
          else await f.pool.query('update person set active=false')
        }
        const client: unknown = await Reflect.apply(connect, own, args)
        return client
      })
      await f.host(own).advance(turn)
    } finally {
      t.mock.restoreAll()
      await own.end()
    }
    assert.equal(f.source.reads, 0)
    assert.deepEqual(await f.events(), [change === 'suspend' ? 'forbidden' : 'stale'])
  }
})

test('a changed publication is reported to the model as stale, without the old answer', async (t) => {
  const f = await setup(t)
  const { turn } = await f.ask()
  f.source.during = async () => {
    await f.pool.query("update fixture_publication set stamp='v2'")
  }
  await f.finish(turn)
  assert.deepEqual(await f.events(), ['reading', 'stale'])
  const told = f.requests[1]?.messages.at(-1)
  assert.partialDeepStrictEqual(told, { role: 'tool', error: true })
  assert.ok(JSON.stringify(told).includes('stale') && !JSON.stringify(told).includes(answer))
})

test('a correction or stop that arrives while the outcome is being saved waits for it', async (t) => {
  for (const refusal of [false, true]) {
    const f = await setup(t)
    const { conversation, turn } = await f.ask()
    let late: Promise<unknown> | undefined
    f.source.evidence = async () => {
      late = refusal
        ? f.chat('conversation.stop', { conversation, turn })
        : f.chat('conversation.message', { conversation, message: 'And costs?' })
      await f.blocked()
      if (refusal) throw new Refusal('stale')
    }
    await f.turns.advance(turn)
    await late
    f.source.evidence = async () => {}
    assert.deepEqual(await f.events(), ['reading', refusal ? 'stale' : 'ok'])
    assert.equal((await f.messages()).length, 1)
    await f.turns.advance(turn)
    // The history stays in order: the request, its one result, then the correction.
    if (!refusal)
      assert.deepEqual(
        f.requests[1]?.messages.map((message) => message.role),
        ['user', 'assistant', 'tool', 'user'],
      )
  }
})

test('after a crash or a failed save the read runs again, and only one answer is ever saved', async (t) => {
  const f = await setup(t)
  const { turn } = await f.ask()
  // The first host never finishes its read before the second one takes over.
  const { promise: held, resolve: release } = Promise.withResolvers<undefined>()
  f.source.during = () => held
  const lost = f.host().advance(turn)
  await until(
    async () => f.source.reads,
    (reads) => reads === 1,
  )
  f.source.during = async () => {}
  await f.pool.query(`create function refuse_answer() returns trigger language plpgsql as
    $$ begin raise exception 'disk full';end $$;
    create trigger refuse_answer before insert on conversation_message
    for each row when (new.kind='tool') execute function refuse_answer()`)
  await assert.rejects(f.turns.advance(turn), /Could not save the answer/)
  assert.deepEqual([await f.messages(), await f.links()], [[], []])
  assert.deepEqual(await f.events(), ['reading', 'reading'])
  await f.pool.query('drop function refuse_answer cascade')

  await f.finish(turn)
  release(undefined)
  await lost
  assert.equal((await f.messages()).length, 1)
  assert.equal((await f.links()).length, 1)
  assert.deepEqual(await f.events(), ['reading', 'reading', 'reading', 'ok', 'stale'])
})

test('an outside client is granted the read over HTTP and loses the answer with the grant', async (t) => {
  const f = await setup(t)
  const ids = await identity(f.pool, randomUUID())
  let app: ReturnType<typeof api> | undefined
  const server = createServer((request, response) => {
    void (async () => {
      const headers = new Headers()
      for (const [key, value] of Object.entries(request.headers)) headers.set(key, String(value))
      const { method = 'GET', url = '/' } = request
      const body = method === 'POST' ? await text(request) : null
      const reply = await app?.fetch(new Request(origin + url, { method, headers, body }))
      response.writeHead(reply?.status ?? 503, Object.fromEntries(reply?.headers ?? []))
      response.end(await reply?.text())
    })()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const origin = 'http://127.0.0.1:' + address.port
  t.after(() => server.close())
  app = api(f.pool, ids, f.metrics, () => true, origin, new Map())

  const client = { client_id: 'dipper-mcp', resource: origin + '/mcp' }
  const scope = 'agent:helper op:metric.query fn:sales'
  const { reply: started } = await form(origin, 'device', { ...client, scope })
  const { operations } = devices(f.pool, client.resource, f.operations)
  const decide = (options: RequestOptions) =>
    registry(f.pool, operations)(
      { userId: 'maya', sessionId: 'session' },
      'grant.decide',
      { code: id(started, 'user_code'), choice: 'approve' },
      options,
    )
  const shown = await decide({})
  assert.ok(!shown.ok && shown.challenge)
  assert.ok((await decide({ proof: { nonce: shown.challenge.nonce, verified: true } })).ok)
  const { reply: issued } = await form(origin, 'token', {
    ...client,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    device_code: id(started, 'device_code'),
  })
  const outside = await connect(client.resource, id(issued, 'access_token'))
  t.after(() => outside.close())

  assert.deepEqual(
    (await outside.listTools()).map((tool) => tool.name),
    ['metric_query'],
  )
  const reply = await outside.callTool('metric_query', { metric: 'sales' })
  assert.ok(reply.ok)
  assert.deepEqual(field(reply.value, 'result'), { value: answer })
  // The in-process hooks cannot be named by a caller.
  assert.partialDeepStrictEqual(
    await outside.callTool('metric_query', { metric: 'sales', agentRead: {} }),
    { ok: false, value: { code: 'invalid_input' } },
  )
  f.source.during = async () => {
    await f.pool.query('update agent_grant set revoked_at=clock_timestamp()')
  }
  const revoked = await outside.callTool('metric_query', { metric: 'sales' })
  assert.partialDeepStrictEqual(revoked, { ok: false, value: { code: 'forbidden' } })
  assert.ok(!JSON.stringify(revoked).includes(answer))
  assert.deepEqual(await f.events(), ['reading', 'ok', 'invalid_input', 'reading', 'forbidden'])
  assert.equal(f.source.reads, 2)
})
