import { randomUUID } from 'node:crypto'
import {
  attribution,
  audit,
  delegate,
  mayCall,
  name,
  object,
  operation,
  Refusal,
  requireAccess,
  rows,
  Type,
  uuid,
  type Call,
  type Static,
  type Tx,
  type Workspace,
} from '@dipper/kernel'
import { maybeId, maybeText, type Intent, type Run } from './store.ts'

export const always = object({
  when: Type.Optional(
    object({
      field: name,
      lte: Type.Integer({ minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }),
    }),
  ),
})
type Choice = Static<typeof always>
const reference = object({ allowance: uuid })
const record = object({
  allowance: uuid,
  person: name,
  agent: name,
  grant_id: maybeId,
  action: Type.String(),
  connection: Type.String(),
  account: name,
  field: maybeText,
  ceiling: Type.Union([Type.Integer(), Type.Null()]),
  created_from: uuid,
  revision: Type.String(),
})
const select = `select id as allowance,owner as person,agent,agent_grant as grant_id,action,connection,account,
  field,ceiling::float8 as ceiling,created_from,revision from allowance`

function allowed(workspace: Workspace, agent: string, intent: Intent) {
  return ![intent.connection, 'agent/' + agent, 'function/' + intent.function].some(
    (target) => workspace.policies('confirmation.always', target).length,
  )
}

function covers(intent: Intent, field: string | null, ceiling: number | null) {
  if (field === null) return ceiling === null
  const value = intent.input[field]
  return typeof value === 'number' && ceiling !== null && value <= ceiling
}

export async function offer(call: Call, run: Run, scope: Choice) {
  const { agent, agent_grant: grant, owner: person, intent } = run
  if (intent.prompt || intent.row) throw new Refusal('blocked')
  requireAccess(agent !== null && person === call.person)
  const current = await delegate(call.tx, call.workspace, { person, agent, grant })
  requireAccess(mayCall(current, run.parent ? 'run.rerun' : 'run.start', intent.function))
  if (run.revision !== call.workspace.revision) throw new Refusal('stale')
  if (!allowed(call.workspace, agent, intent)) throw new Refusal('blocked')
  if (!covers(intent, scope.when?.field ?? null, scope.when?.lte ?? null))
    throw new Refusal('invalid_input')
  return {
    person,
    agent,
    grant,
    action: intent.action,
    connection: intent.connection,
    account: intent.account,
    when: scope.when ?? null,
    revision: run.revision,
    warning:
      'Future matching requests by this agent can proceed without asking you, even if prompted by misleading content. Overlap and approval checks still apply.',
  }
}
export type Offer = Awaited<ReturnType<typeof offer>>
export async function accept(tx: Tx, trace: string, run: string, endpoint: string, scope: Offer) {
  const id = randomUUID()
  const { person, agent, grant, action, connection, account, when, revision } = scope
  // Different questions may replace the same grant, even when neither
  // transaction saw a previous row. Order those choices before revoking.
  await tx.query('select pg_advisory_xact_lock(hashtextextended($1,3))', [
    JSON.stringify([person, agent, grant, action, connection]),
  ])
  // Supersede rather than accumulate conditions for this agent and action.
  await tx.query(
    `update allowance set revoked_at=clock_timestamp()
    where owner=$1 and agent=$2 and agent_grant is not distinct from $3 and action=$4 and connection=$5
      and revoked_at is null`,
    [person, agent, grant, action, connection],
  )
  await tx.query(
    `insert into allowance(id,owner,agent,agent_grant,action,connection,account,endpoint,field,
    ceiling,created_from,revision)values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      id,
      person,
      agent,
      grant,
      action,
      connection,
      account,
      endpoint,
      when?.field ?? null,
      when?.lte ?? null,
      run,
      revision,
    ],
  )
  await audit(
    tx,
    {
      actor: 'person/' + person,
      trace,
      run,
      operation: 'confirmation.always',
      target: 'allowance/' + id,
      revision,
    },
    'granted',
  )
}

// Never release a previously submitted request because the person answered
// another question. Pin an eligible allowance at start; reuse only that one.
export async function matchAllowance(
  { tx, agent, workspace, person }: Omit<Call, 'trace'>,
  intent: Intent,
  endpoint: string,
) {
  if (!agent || !allowed(workspace, agent.agent, intent)) return null
  const [row] = await rows(
    tx,
    record,
    select +
      ` where owner=$1 and agent=$2 and agent_grant is not distinct from $3
    and action=$4 and connection=$5 and account=$6 and endpoint=$7 and revoked_at is null for share`,
    [person, agent.agent, agent.grant, intent.action, intent.connection, intent.account, endpoint],
  )
  return row && covers(intent, row.field, row.ceiling) ? row.allowance : null
}

export async function recordUse(tx: Tx, run: Run, trace: string, revision: string) {
  if (!run.allowance || !run.agent) throw new Error('Missing allowance')
  await audit(
    tx,
    {
      ...attribution(run.owner, run.agent, run.agent_grant),
      trace,
      run: run.id,
      operation: 'confirmation.always',
      target: 'allowance/' + run.allowance,
      revision,
    },
    'used',
  )
}

export const listAllowances = operation({
  name: 'confirmation.grants',
  effect: 'read',
  input: object({ person: Type.Optional(name) }),
  output: Type.Array(record),
  authorize({ workspace, person }, input) {
    const owner = input.person ?? person
    requireAccess(person === owner || workspace.inGroup(person, 'group/admins'))
    return { target: 'person/' + owner, owner }
  },
  execute: ({ tx }, _input, { owner }) =>
    rows(tx, record, select + ' where owner=$1 and revoked_at is null order by id', [owner]),
})
export const revokeAllowance = operation({
  name: 'confirmation.revoke',
  effect: 'write',
  exclusive: true,
  input: reference,
  output: reference,
  async authorize({ workspace, person, tx }, { allowance }) {
    const [row] = await rows(tx, record, select + ' where id=$1 for update', [allowance])
    requireAccess(
      row !== undefined && (person === row.person || workspace.inGroup(person, 'group/admins')),
    )
    return { target: 'allowance/' + allowance, row }
  },
  decision: (_call, _input, { row }) => ({ revoke: row }),
  async execute({ tx }, input) {
    await tx.query(
      'update allowance set revoked_at=clock_timestamp() where id=$1 and revoked_at is null',
      [input.allowance],
    )
    await tx.query(
      `insert into outbox(run,kind) select id,'wake' from run where allowance=$1 and state='waiting'`,
      [input.allowance],
    )
    return input
  },
})
