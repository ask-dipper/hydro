import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { postgres } from '../../../test/support/postgres.ts'
import {
  migrate,
  object,
  operation,
  Pool,
  registry,
  requireAccess,
  Type,
  uuid,
  type Call,
  type Session,
} from '../src/index.ts'

const maya = { userId: 'maya', sessionId: randomUUID() }
const leo = { userId: 'leo', sessionId: randomUUID() }
const input = object({ amount: Type.Integer(), memo: Type.String() })
const output = object({ change: uuid })

function authorize({ workspace, person }: Call) {
  const target = 'record/one'
  requireAccess(workspace.allows(person, 'record.edit', target))
  return { target }
}
async function execute({ tx, trace }: Call, { amount, memo }: { amount: number; memo: string }) {
  await tx.query('insert into change_log values($1,$2,$3)', [trace, amount, memo])
  return { change: trace }
}

async function fixture(t: TestContext) {
  const db = await postgres()
  const pool = new Pool({ connectionString: db.url })
  t.after(async () => {
    await pool.end()
    await db.close()
  })
  await migrate(pool)
  await pool.query(`create table change_log (trace uuid primary key, amount int not null, memo text not null);
    insert into person(name,identity_id) values ('maya','maya'),('leo','leo')`)
  const rules = [
    {
      kind: 'group',
      name: 'staff',
      allows: [{ may: ['record.edit'], on: ['record/one'] }],
      members: ['person/maya', 'person/leo'],
    },
  ]
  await pool.query('insert into workspace(revision,definitions) values ($1,$2)', [
    'a'.repeat(40),
    JSON.stringify(rules),
  ])
  const edit = operation({
    name: 'record.edit',
    effect: 'write',
    input,
    output,
    authorize,
    execute,
  })
  const decide = operation({
    name: 'record.decide',
    effect: 'write',
    input,
    output,
    authorize,
    execute,
    decision: ({ workspace }, value) => ({ value, revision: workspace.revision }),
  })
  const read = operation({
    name: 'record.read',
    effect: 'read',
    input: object({}),
    output: object({ email: Type.String() }),
    authorize,
    execute: () => ({ email: 'sensitive@example.com' }),
  })
  return { pool, invoke: registry(pool, [edit, decide, read]) }
}

const value = { amount: 20, memo: 'example' }
const options = { key: 'shared-key' }

test('follow-up 20: one edit, durable receipt, evidence for every attempt and no replay after revocation', async (t) => {
  const { invoke, pool } = await fixture(t)
  const write = (as: Session) => invoke(as, 'record.edit', value, options)
  const replies = await Promise.all(Array.from({ length: 8 }, () => write(maya)))
  assert.ok(replies.every((r) => r.ok))
  const { rows } = await pool.query<{ trace: string }>('select trace from change_log')
  assert.equal(rows.length, 1)
  for (const r of replies) assert.partialDeepStrictEqual(r, { result: { change: rows[0]?.trace } })
  const repeats = await pool.query(
    "select * from audit_event where outcome='repeated' and repeat_of=$1",
    [rows[0]?.trace],
  )
  assert.equal(repeats.rowCount, 7)
  const different = await invoke(maya, 'record.edit', { ...value, amount: 21 }, options)
  assert.partialDeepStrictEqual(different, { code: 'conflict' })
  assert.ok((await write(leo)).ok)
  assert.equal((await pool.query('select * from change_log')).rowCount, 2)
  assert.partialDeepStrictEqual(await invoke(maya, 'record.read', {}, options), {
    result: { email: 'sensitive@example.com' },
  })

  await pool.query('update workspace set definitions=$1', [
    JSON.stringify([{ kind: 'group', name: 'staff', allows: [], members: [] }]),
  ])
  for (const r of [await write(maya), await invoke(maya, 'record.read', {}, options)]) {
    assert.partialDeepStrictEqual(r, { code: 'forbidden' })
    assert.ok(!('result' in r))
  }
  assert.equal((await pool.query('select * from receipt')).rowCount, 2)
})

test('a failed audit cannot leave an edit or a successful receipt', async (t) => {
  const { invoke, pool } = await fixture(t)
  await pool.query(`create function break_event() returns trigger language plpgsql as
    $$ begin raise exception 'simulated failure';end $$;
    create trigger fail before insert on audit_event for each row execute function break_event()`)
  assert.partialDeepStrictEqual(await invoke(maya, 'record.edit', value, options), {
    code: 'unavailable',
  })
  for (const table of ['receipt', 'change_log', 'audit_event'])
    assert.equal((await pool.query('select 1 from ' + table)).rowCount, 0)
  await pool.query('drop trigger fail on audit_event')
  assert.ok((await invoke(maya, 'record.edit', value, options)).ok)
  assert.equal((await pool.query('select * from change_log')).rowCount, 1)
})

test('fresh proof is single-use and bound to session, input, key and the exact summary', async (t) => {
  const { invoke, pool } = await fixture(t)
  const start = await invoke(maya, 'record.decide', value)
  assert.ok(!start.ok && start.challenge)
  const nonce = start.challenge.nonce
  const proof = { nonce, verified: true }
  const rejected = async (session: Session, amount: number, verified: boolean, key?: string) => {
    const r = await invoke(
      session,
      'record.decide',
      { ...value, amount },
      { proof: { nonce, verified }, ...(key && { key }) },
    )
    assert.partialDeepStrictEqual(r, { code: 'presence_failed' })
  }
  await rejected(maya, 20, false)
  await rejected(maya, 30, true)
  await rejected(maya, 20, true, 'new')
  await rejected({ ...maya, sessionId: randomUUID() }, 20, true)
  await rejected(leo, 20, true)
  await pool.query('update workspace set revision=$1', ['b'.repeat(40)])
  await rejected(maya, 20, true)
  await pool.query('update workspace set revision=$1', ['a'.repeat(40)])
  assert.equal((await pool.query('select * from change_log')).rowCount, 0)
  const respond = () => invoke(maya, 'record.decide', value, { proof })
  const replies = await Promise.all([respond(), respond()])
  assert.equal(replies.filter((r) => r.ok).length, 1)
  assert.equal((await pool.query('select * from change_log')).rowCount, 1)
})
