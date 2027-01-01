import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { field } from '../../../test/support/flow.ts'
import { postgres } from '../../../test/support/postgres.ts'
import {
  agentTools,
  delegate,
  currentWorkspace,
  migrate,
  name,
  object,
  one,
  operation,
  outsideRead,
  Pool,
  Refusal,
  registry,
  requireAccess,
  transaction,
  Type,
  type RequestOptions,
} from '../src/index.ts'

// Stands in for a private query server. It runs `during` while the answer is on its way.
let reads: string[] = []
let during = async () => {}
let evidence = async () => {}
let pool: Pool
let db: Awaited<ReturnType<typeof postgres>>

const input = object({ metric: name })
const output = object({ value: Type.Integer() })
const publication = object({ stamp: Type.Union([Type.String(), Type.Null()]) })
const query = (options: { name: string; delegation?: 'operation' | 'function' }) =>
  outsideRead({
    ...options,
    description: 'Query a metric.',
    input,
    output,
    async authorize({ tx, workspace, person }, { metric }) {
      const target = 'function/' + metric
      requireAccess(workspace.allows(person, 'metric.query', target))
      const { stamp } = await one(tx, publication, 'select stamp from publication')
      return { target, sql: 'select ' + metric, ...(stamp !== null && { readStamp: stamp }) }
    },
    async read({ sql }) {
      reads.push(sql)
      await during()
      return { value: 42 }
    },
    async disclosed({ tx, trace, person, agent }, { metric }, plan, { value }) {
      await tx.query('insert into query_link values($1,$2,$3,$4,$5,$6,$7)', [
        ...[trace, person, agent?.agent ?? null, metric, plan.sql, plan.readStamp ?? null, value],
      ])
      await evidence()
    },
  })
const operations = [
  query({ name: 'metric.query', delegation: 'function' }),
  query({ name: 'metric.private' }),
  operation({
    name: 'note.write',
    delegation: 'operation',
    effect: 'write',
    input: object({}),
    output: object({}),
    authorize: () => ({ target: 'workspace/current' }),
    execute: () => ({}),
  }),
]

const tools = { operations: ['metric.query', 'metric.private', 'note.write'], functions: ['sales'] }
const definitions = (over: { tools?: object; staff?: object[] } = {}) =>
  JSON.stringify([
    {
      kind: 'group',
      name: 'staff',
      members: ['person/maya'],
      allows: over.staff ?? [
        { may: ['agent.use'], on: ['agent/helper'] },
        { may: ['metric.query'], on: ['function/sales', 'function/costs'] },
      ],
    },
    {
      kind: 'agent',
      name: 'helper',
      instructions: 'Help.',
      model: 'default',
      tools: over.tools ?? tools,
    },
  ])
const configure = (over?: Parameters<typeof definitions>[0], revision = 'a') =>
  pool.query('update workspace set definitions=$1,revision=$2', [
    definitions(over),
    revision.repeat(40),
  ])
const publish = (stamp: string | null) => pool.query('update publication set stamp=$1', [stamp])

before(async () => {
  db = await postgres()
  pool = new Pool({ connectionString: db.url })
  await migrate(pool)
  await pool.query(`create table publication(stamp text);
    insert into publication values('v1');
    create table query_link(trace uuid, person text, agent text, metric text, sql text, stamp text, value int);
    insert into person(name,identity_id) values('maya','maya')`)
  await pool.query('insert into workspace(revision,definitions) values($1,$2)', [
    'a'.repeat(40),
    definitions(),
  ])
})
after(async () => {
  await pool.end()
  await db.close()
})
beforeEach(async () => {
  reads = []
  during = async () => {}
  evidence = async () => {}
  await publish('v1')
  await configure()
  await pool.query('update person set active=true')
  await pool.query('truncate query_link')
})

const signedIn: RequestOptions = { stillSignedIn: async () => true }
const maya = { userId: 'maya', sessionId: 'session' }
const sales = { metric: 'sales' }
async function granted() {
  const grant = randomUUID()
  await pool.query(
    `insert into agent_grant(id,person,agent,client,operations,functions,expires_at)
    values($1,'maya','helper','test_client',$2,$3,clock_timestamp()+interval '1 hour')`,
    [grant, tools.operations, tools.functions],
  )
  return { person: 'maya', agent: 'helper', grant }
}
const invoke = (...args: Parameters<ReturnType<typeof registry>>) =>
  registry(pool, operations)(...args)
async function events(trace: string) {
  const { rows } = await pool.query<{ outcome: string }>(
    'select outcome from audit_event where trace=$1 order by id',
    [trace],
  )
  return rows.map((row) => row.outcome)
}
const links = async () =>
  (await pool.query<Record<string, unknown>>('select * from query_link')).rows

test('an outside agent and a person each get one audited answer with linked evidence', async () => {
  const agent = await granted()
  for (const [session, options, actor] of [
    [agent, {}, 'agent/helper'],
    [maya, signedIn, 'person/maya'],
  ] as const) {
    await pool.query('truncate query_link')
    const reply = await invoke(session, 'metric.query', sales, options)
    assert.partialDeepStrictEqual(reply, { ok: true, result: { value: 42 } })
    const linked = {
      ...{ trace: reply.trace, person: 'maya', agent: session === agent ? 'helper' : null },
      ...{ metric: 'sales', sql: 'select sales', stamp: 'v1', value: 42 },
    }
    assert.deepEqual(await links(), [linked])
    const { rows } = await pool.query(
      'select actor,represented,grant_id,target,outcome from audit_event where trace=$1 order by id',
      [reply.trace],
    )
    const event = {
      actor,
      represented: session === agent ? 'person/maya' : null,
      grant_id: session === agent ? agent.grant : null,
      target: 'function/sales',
    }
    assert.deepEqual(rows, [
      { ...event, outcome: 'reading' },
      { ...event, outcome: 'ok' },
    ])
  }
  assert.equal(reads.length, 2)
})

test('nothing stays locked or in a transaction while the answer is on its way', async () => {
  const agent = await granted()
  let checkedLocks = false
  during = async () => {
    const tx = await pool.connect()
    try {
      await tx.query('begin')
      for (const table of ['workspace', 'person', 'agent_grant', 'publication'])
        await tx.query(`select 1 from ${table} for update nowait`)
      const { rowCount } = await tx.query(
        `select 1 from pg_stat_activity where datname=current_database()
        and pid<>pg_backend_pid() and state like 'idle in transaction%'`,
      )
      assert.equal(rowCount, 0)
      await tx.query('rollback')
      checkedLocks = true
    } finally {
      tx.release()
    }
  }
  assert.ok((await invoke(agent, 'metric.query', sales)).ok)
  assert.ok(checkedLocks)
})

test('any change to authority or source during the read discards the answer and its evidence', async () => {
  const [search, use] = [
    { ...tools, operations: ['note.write'] },
    { ...tools, functions: [] },
  ]
  const revoke = (sql: string) => () => pool.query(sql)
  const cases: [string, string, () => Promise<unknown>][] = [
    ['grant revoked', 'forbidden', revoke('update agent_grant set revoked_at=clock_timestamp()')],
    ['grant expired', 'forbidden', revoke('update agent_grant set expires_at=clock_timestamp()')],
    ['grant narrowed', 'forbidden', revoke("update agent_grant set functions='{}'")],
    ['person suspended', 'forbidden', revoke('update person set active=false')],
    // The revision is unchanged here, so only the repeated check can refuse.
    ['operation removed', 'forbidden', () => configure({ tools: search })],
    ['function removed', 'forbidden', () => configure({ tools: use })],
    [
      'agent access lost',
      'forbidden',
      () => configure({ staff: [{ may: ['metric.query'], on: ['function/sales'] }] }),
    ],
    [
      'data access lost',
      'forbidden',
      () => configure({ staff: [{ may: ['agent.use'], on: ['agent/helper'] }] }),
    ],
    ['workspace changed', 'stale', () => configure({}, 'b')],
    ['publication changed', 'stale', () => publish('v2')],
    ['publication removed', 'stale', () => publish(null)],
  ]
  for (const [label, code, change] of cases) {
    await configure()
    await publish('v1')
    await pool.query('update person set active=true')
    const agent = await granted()
    during = async () => {
      await change()
    }
    const reply = await invoke(agent, 'metric.query', sales)
    assert.partialDeepStrictEqual(reply, { ok: false, code }, label)
    assert.ok(!('result' in reply), label)
    assert.deepEqual(await events(reply.trace), ['reading', code], label)
  }
  await configure()
  await publish(null)
  await pool.query('update person set active=true')
  during = async () => {
    await publish('v1')
  }
  const appeared = await invoke(await granted(), 'metric.query', sales)
  assert.partialDeepStrictEqual(appeared, { code: 'stale' })
  assert.equal(reads.length, cases.length + 1)
  assert.deepEqual(await links(), [])
})

test('a person who signs out during the read gets nothing', async () => {
  let signed = true
  during = async () => {
    signed = false
  }
  const reply = await invoke(maya, 'metric.query', sales, { stillSignedIn: async () => signed })
  assert.partialDeepStrictEqual(reply, { ok: false, code: 'sign_in' })
  assert.partialDeepStrictEqual(await invoke(maya, 'metric.query', sales), { code: 'sign_in' })
  assert.equal(reads.length, 1)
  assert.deepEqual(await links(), [])
})

test('failed evidence withholds the answer and rolls back with it', async () => {
  const agent = await granted()
  for (const [error, code] of [
    [new Error('private detail'), 'unavailable'],
    [new Refusal('stale'), 'stale'],
  ] as const) {
    evidence = () => Promise.reject(error)
    const reply = await invoke(agent, 'metric.query', sales)
    assert.partialDeepStrictEqual(reply, { ok: false, code })
    assert.ok(!JSON.stringify(reply).includes('private detail'))
    assert.deepEqual(await events(reply.trace), ['reading', code])
  }
  evidence = async () => {}
  during = () => Promise.reject(new Error('private detail'))
  const failed = await invoke(agent, 'metric.query', sales)
  assert.partialDeepStrictEqual(failed, { ok: false, code: 'unavailable' })
  assert.deepEqual(await events(failed.trace), ['reading', 'unavailable'])
  assert.deepEqual(await links(), [])
})

test('refusals before the read contact nothing', async () => {
  const agent = await granted()
  const turn = { current: async () => {}, deliver: async () => {} }
  const builtIn = { ...agent, grant: null }
  const exposed = await transaction(pool, async (tx) =>
    agentTools(operations, await delegate(tx, await currentWorkspace(tx), agent)),
  )
  assert.deepEqual(
    exposed.map((tool) => tool.name),
    ['metric_query', 'note_write'],
  )
  const refused = async (code: string, ...args: Parameters<typeof invoke>) => {
    const reply = await invoke(...args)
    assert.equal(field(reply, 'code'), code)
    assert.deepEqual(await events(reply.trace), [code])
  }
  // Listed among the agent's tools, but its developer never allowed delegation.
  await refused('forbidden', agent, 'metric.private', sales)
  await refused('forbidden', agent, 'metric.query', { metric: 'costs' })
  await refused('invalid_input', agent, 'metric.query', { metric: 'sales', sql: 'drop' })
  await refused('invalid_input', agent, 'metric.query', sales, { limit: 'all' })
  // A built-in agent has no session to recheck, so it must supply its turn.
  await refused('forbidden', builtIn, 'metric.query', sales)
  await refused('forbidden', agent, 'metric.query', sales, { agentRead: turn })
  await refused('forbidden', maya, 'metric.query', sales, { ...signedIn, agentRead: turn })
  await refused('forbidden', builtIn, 'note.write', {}, { agentRead: turn, key: 'k' })
  // A network read must never run inside a caller's transaction.
  await transaction(pool, async (tx) => {
    assert.partialDeepStrictEqual(
      await invoke(builtIn, 'metric.query', sales, { agentStep: tx, agentRead: turn }),
      { code: 'forbidden' },
    )
  })
  await pool.query(`create function deny_reads() returns trigger language plpgsql as
      $$ begin raise exception 'no evidence';end $$;
      create trigger deny_reads before insert on audit_event
      for each row when (new.outcome='reading') execute function deny_reads()`)
  try {
    assert.partialDeepStrictEqual(await invoke(agent, 'metric.query', sales), {
      code: 'unavailable',
    })
  } finally {
    await pool.query('drop function deny_reads cascade')
  }
  assert.deepEqual(reads, [])
})
