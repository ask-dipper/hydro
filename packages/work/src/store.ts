import { readFile } from 'node:fs/promises'
import {
  audit,
  attribution,
  name,
  object,
  one,
  rows,
  transaction,
  Type,
  uuid,
  type Pool,
  type Static,
  type Tx,
} from '@hydro/kernel'
import { rowPin } from './record-contract.ts'
import { codeStep, eligibilityCheck, inputStep, validateInput, values } from './definition.ts'
import { migratePublications } from '@hydro/publication'

export async function migrateWork(pool: Pool) {
  await migratePublications(pool)
  const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8')
  await transaction(pool, async (tx) => {
    await tx.query(sql)
  })
}

export const intent = object({
  function: name,
  prompt: Type.Optional(inputStep),
  code: Type.Optional(codeStep),
  row: Type.Optional(rowPin),
  eligible_when: Type.Optional(eligibilityCheck),
  action: Type.String(),
  connection: Type.String(),
  account: name,
  input: values,
})
export type Intent = Static<typeof intent>
export const maybeId = Type.Union([uuid, Type.Null()])
export const outsideId = Type.String({
  minLength: 1,
  maxLength: 160,
  pattern: '^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$',
})
export const maybeOutsideId = Type.Union([outsideId, Type.Null()])
export const maybeText = Type.Union([Type.String(), Type.Null()])
const maybeInt = Type.Union([Type.Integer(), Type.Null()])
export const runState = Type.Union([
  Type.Literal('queued'),
  Type.Literal('running'),
  Type.Literal('waiting'),
  Type.Literal('needs_review'),
  Type.Literal('succeeded'),
  Type.Literal('failed'),
  Type.Literal('canceled'),
])
export const actionState = Type.Union([
  Type.Literal('ready'),
  Type.Literal('sending'),
  Type.Literal('unknown'),
  Type.Literal('happened'),
  Type.Literal('did_not_happen'),
])

export const owner = Type.String({ pattern: '^(service/)?[a-z][a-z0-9_]{0,62}$' })
export const inputRow = object({
  id: uuid,
  run: uuid,
  kind: Type.Literal('input'),
  recipient: Type.String(),
  expires: Type.Integer(),
  state: Type.Union([
    Type.Literal('pending'),
    Type.Literal('answered'),
    Type.Literal('expired'),
    Type.Literal('withdrawn'),
  ]),
  responder: maybeText,
  answered_at: maybeInt,
  answer: Type.Union([Type.Null(), values]),
})
export type InputRow = Static<typeof inputRow>
export const inputsSQL = `select id,run,'input' as kind,recipient,state,responder,answer,
 floor(extract(epoch from expires_at)*1000)::float8 as expires,
 floor(extract(epoch from answered_at)*1000)::float8 as answered_at from input_request`
const record = object({
  id: uuid,
  owner,
  service: maybeText,
  routine: maybeText,
  started_by: maybeText,
  review_prior: Type.Array(uuid),
  external_prior: Type.Array(Type.String()),
  agent: maybeText,
  agent_grant: maybeId,
  allowance: maybeId,
  revision: Type.String(),
  state: runState,
  reason: maybeText,
  detail: maybeText,
  canceled: Type.Boolean(),
  authority_lost: Type.Boolean(),
  access_ended: maybeText,
  held: maybeId,
  parent: maybeId,
  intent,
  endpoint: Type.String(),
  scope: Type.String(),
  key: uuid,
  remembered: maybeInt,
  action_state: actionState,
  attempts: Type.Integer(),
  outside_id: maybeOutsideId,
  undo_action: maybeText,
  undo_snapshot: Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Null()]),
  recovery: maybeId,
  last_known: Type.Union([actionState, Type.Null()]),
  first_sent: maybeInt,
})
export const egressAttempt = object({
  host: Type.String(),
  method: Type.String(),
  status: Type.Union([Type.Integer(), Type.Null()]),
  outcome: Type.String(),
  durationMs: Type.Integer(),
})
export const codeStepRow = object({
  step_id: name,
  state: Type.Union([Type.Literal('succeeded'), Type.Literal('failed')]),
  limit_hit: maybeText,
  output: Type.Union([Type.Null(), values]),
  duration_ms: Type.Integer(),
  egress: Type.Array(egressAttempt),
})
export type CodeStepRow = Static<typeof codeStepRow>
export type Run = Static<typeof record> & {
  information?: InputRow
  code_step?: CodeStepRow
  code_step_attempted?: boolean
  original_input?: Intent['input']
}

export async function findRun(tx: Tx, id: string, lock = false): Promise<Run | undefined> {
  const [run] = await rows(
    tx,
    record,
    `
    select r.id,coalesce('service/'||r.service,r.owner) as owner,r.service,r.routine,r.started_by,r.review_prior,
      r.external_prior,r.agent,r.agent_grant,r.allowance,r.work_revision as revision,r.state,r.reason,r.detail,r.cancel_requested as canceled,
      r.authority_lost,r.access_ended,r.held_by as held,r.rerun_of as parent,a.intent,a.endpoint,a.overlap_key as scope,
      a.outside_key as key,a.remembered_seconds as remembered,
      case when gap.run is not null and a.state in ('ready','sending') then 'unknown' else a.state end as action_state,
      gap.recovery,gap.last_known,
      a.attempts,a.outside_id,a.undo_action,a.undo_snapshot,floor(extract(epoch from a.first_sent_at)*1000)::float8 as first_sent
    from run r join action_record a on a.run=r.id left join recovery_action gap on gap.run=r.id where r.id=$1 ` +
      // A concurrent holder may need a foreign-key reference to this run while it
      // owns the overlap lock. Don't block KEY SHARE: these IDs never change.
      (lock ? 'for no key update of r,a' : ''),
    [id],
  )
  const prompt = run?.intent.prompt
  const code = run?.intent.code
  if (!run || (!prompt && !code)) return run
  if (code) {
    const [step] = await rows(
      tx,
      codeStepRow,
      'select step_id,state,limit_hit,output,duration_ms,egress from code_step where run=$1',
      [id],
    )
    if (!step) {
      const attempted = await tx.query('select 1 from code_step_attempt where run=$1', [id])
      return { ...run, code_step_attempted: Boolean(attempted.rowCount) }
    }
    const original_input = run.intent.input
    if (step.state === 'succeeded') {
      if (!step.output) throw new Error('Missing code step output')
      validateInput(code.output, step.output)
      run.intent.input = { ...original_input, ...step.output }
    }
    return { ...run, code_step: step, code_step_attempted: true, original_input }
  }
  if (!prompt) return run
  const [information] = await rows(tx, inputRow, inputsSQL + ' where run=$1', [id])
  if (!information) return run
  if (information.recipient !== prompt.input.from) throw new Error('Wrong input recipient')
  // No approval or dispatch ever sees placeholders. Materialize the exact
  // payload from two immutable parts, leaving the initial input alone.
  const original_input = run.intent.input
  if (information.state === 'answered') {
    if (!information.answer) throw new Error('Missing step output')
    validateInput(prompt.input.schema, information.answer)
    run.intent.input = { ...original_input, ...information.answer }
  }
  return { ...run, information, original_input }
}

export const decisionKind = Type.Union([Type.Literal('approval'), Type.Literal('confirmation')])
export const decisionRow = object({
  id: uuid,
  kind: decisionKind,
  run: uuid,
  recipient: Type.String(),
  prior: Type.Array(uuid),
  external_prior: Type.Array(Type.String()),
  state: Type.Union([
    Type.Literal('pending'),
    Type.Literal('approved'),
    Type.Literal('rejected'),
    Type.Literal('expired'),
    Type.Literal('withdrawn'),
  ]),
  expires: Type.Integer(),
  responder: maybeText,
})
export type Decision = Static<typeof decisionRow>

export const decisionsSQL = `select id,kind,run,recipient,prior,external_prior,state,responder,
  floor(extract(epoch from expires_at)*1000)::float8 as expires from decision`
export function history(tx: Tx, run: string) {
  return rows(tx, decisionRow, decisionsSQL + ' where run=$1 order by created_at,id', [run])
}

export const earlier = object({ run: uuid, owner, input: values })
const prior = object({
  ...earlier.properties,
  source: maybeText,
  fn: name,
  connection: Type.String(),
  action: Type.String(),
})
export function overlaps(tx: Tx, ids: string[]) {
  return rows(
    tx,
    prior,
    `select r.id as run,coalesce('service/'||r.service,r.owner) as owner,(a.intent->'input')||coalesce(i.answer,'{}'::jsonb) as input,
    a.intent->'row'->>'dataset' as source,a.intent->>'function' as fn,a.intent->>'connection' as connection,a.intent->>'action' as action
    from run r join action_record a on a.run=r.id left join input_request i on i.run=r.id
    where r.id=any($1) and a.state='happened'
      and not exists (select 1 from action_undo u where u.original_run=r.id and u.state='happened')
    order by r.created_at,r.id`,
    [ids],
  )
}

export async function wake(tx: Tx, id: string) {
  await tx.query("insert into outbox(run,kind) values ($1,'wake')", [id])
}

export function recordEvent(
  tx: Tx,
  run: Run,
  trace: string,
  revision: string,
  outcome: string,
  target = run.intent.connection,
) {
  return audit(
    tx,
    {
      ...(run.service ? { actor: run.owner } : attribution(run.owner, run.agent, run.agent_grant)),
      trace,
      operation: run.intent.action,
      target,
      revision,
      run: run.id,
    },
    outcome,
  )
}

const timeRow = object({ now: Type.Integer() })
export async function now(tx: Tx) {
  const { now } = await one(
    tx,
    timeRow,
    'select floor(extract(epoch from clock_timestamp())*1000)::float8 as now',
  )
  return now
}
