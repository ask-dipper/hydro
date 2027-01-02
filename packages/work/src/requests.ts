import { randomUUID } from 'node:crypto'
import {
  object,
  operation,
  Refusal,
  requireAccess,
  Type,
  uuid,
  type Call,
  type Static,
  type Workspace,
  type Tx,
  type Subject,
} from '@hydro/kernel'
import { fingerprint, overlapKey, retention, type Accounts } from './connector.ts'
import { matchAllowance } from './allowance.ts'
import type { Authorized } from './routine.ts'
import { buildView, findWork, inspectBuild, type Build } from './build.ts'
import { resolveStart, rowAuthority, seesSource, startInput } from './record-source.ts'
import type { RowPin } from './record-contract.ts'
import { invocation, plan, values } from './definition.ts'
import {
  actionState,
  codeStepRow,
  decisionRow,
  earlier,
  overlaps,
  history,
  inputRow,
  intent,
  maybeId,
  maybeOutsideId,
  maybeText,
  runState,
  wake,
  type Run,
} from './store.ts'

export const runRef = object({ run: uuid })
const view = object({
  run: uuid,
  state: runState,
  owner: Type.String(),
  agent: maybeText,
  routine: maybeText,
  started_by: maybeText,
  earlier: Type.Optional(Type.Array(earlier)),
  withheld: Type.Optional(Type.Integer()),
  settled_absent: Type.Optional(Type.Array(uuid)),
  revision: Type.String(),
  reason: maybeText,
  detail: Type.Optional(maybeText),
  external_prior: Type.Optional(Type.Array(Type.String())),
  access_ended: Type.Optional(Type.String()),
  intent,
  action: actionState,
  attempts: Type.Integer(),
  outside_id: maybeOutsideId,
  held_by: maybeId,
  rerun_of: maybeId,
  cancel_requested: Type.Boolean(),
  decisions: Type.Array(decisionRow),
  information: Type.Optional(inputRow),
  code_step: Type.Optional(codeStepRow),
  original_input: Type.Optional(values),
})

export function prepare(
  accounts: Accounts,
  call: Call,
  request: Static<typeof invocation>,
  pin?: Authorized,
  row?: RowPin,
) {
  const { workspace, person } = call
  if (call.agent) requireAccess(call.agent.tools.functions.includes(request.function))
  return forActor(
    accounts,
    workspace,
    pin ? { service: pin.principal } : person,
    request,
    pin,
    row,
    pin ? 'service' : call.agent ? 'agent' : 'person',
  )
}
function forActor(
  accounts: Accounts,
  workspace: Workspace,
  actor: Subject,
  request: Static<typeof invocation>,
  pin?: Authorized,
  row?: RowPin,
  caller: 'person' | 'agent' | 'service' = typeof actor === 'string' ? 'person' : 'service',
) {
  const {
    target,
    action,
    connection,
    connector,
    account,
    declaration,
    undo,
    eligible_when,
    prompt,
    code,
  } = plan(workspace, actor, request, pin?.definition, row?.dataset, caller)
  if (pin && (connection !== 'connection/' + pin.binding.name || account !== pin.binding.account))
    throw new Refusal('blocked')
  const receiver = accounts.get(account)
  if (!receiver || (receiver.connector ?? 'test') !== connector) throw new Refusal('blocked')
  const intent = {
    ...request,
    action,
    connection,
    account,
    ...(eligible_when && { eligible_when }),
    ...(prompt && { prompt }),
    ...(code && { code }),
    ...(row && { row }),
  }
  return {
    target,
    run: randomUUID(),
    intent,
    endpoint: fingerprint(receiver.origin),
    scope: overlapKey(intent, declaration.overlap),
    remembered: retention(declaration.remembered_seconds, receiver.rememberedSeconds),
    undo: undo === 'none' ? null : undo,
  }
}

export async function enqueue(
  call: Call,
  prepared: ReturnType<typeof prepare>,
  parent: string | null = null,
  pin?: Authorized,
) {
  const { tx, workspace, person } = call
  const { run, intent, endpoint } = prepared
  requireAccess(!(call.agent && pin))
  // An answer can change a payment or destination. A standing agent grant
  // for the initial input cannot cover an as yet unknown action.
  const allowance =
    intent.prompt || intent.code || intent.row ? null : await matchAllowance(call, intent, endpoint)
  await tx.query(
    `insert into run(id,owner,work_revision,rerun_of,agent,agent_grant,allowance,routine,service,started_by)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      run,
      pin ? null : person,
      pin?.revision ?? workspace.revision,
      parent,
      call.agent?.agent ?? null,
      call.agent?.grant ?? null,
      allowance,
      pin?.routine ?? null,
      pin?.principal ?? null,
      pin ? person : null,
    ],
  )
  return stage(tx, prepared)
}

// A scheduled action has a service, never a fabricated person. Its
// occurrence, the run and the outbox message share one transaction.
export async function enqueueScheduled(
  tx: Tx,
  workspace: Workspace,
  accounts: Accounts,
  cause: { principal: string; routine: string; revision: string },
  request: Static<typeof invocation>,
) {
  const prepared = forActor(accounts, workspace, { service: cause.principal }, request)
  await tx.query('insert into run(id,service,routine,work_revision) values($1,$2,$3,$4)', [
    prepared.run,
    cause.principal,
    cause.routine,
    cause.revision,
  ])
  return stage(tx, prepared)
}

async function stage(
  tx: Tx,
  { run, intent, endpoint, scope, remembered, undo }: ReturnType<typeof prepare>,
) {
  // Order admission against a manual finding of absence. This must be
  // separate from the send lock: a row request already owns the dataset
  // lock, while dispatch takes the send lock before checking its row.
  await tx.query('select pg_advisory_xact_lock_shared(hashtextextended($1,4))', [scope])
  await tx.query(
    `insert into action_record(run,intent,endpoint,overlap_key,outside_key,remembered_seconds,undo_action)
    values ($1,$2,$3,$4,$5,$6,$7)`,
    [run, intent, endpoint, scope, randomUUID(), remembered, undo],
  )
  await tx.query("insert into outbox(run,kind) values ($1,'start')", [run])
  return { run }
}

export function start(accounts: Accounts) {
  return operation({
    name: 'run.start',
    description:
      'Request an external action. It may need human confirmation or approval. A run ID is not a delivery receipt. Use dataset.build for a pipeline.',
    delegation: 'function',
    effect: 'external',
    input: startInput,
    output: runRef,
    authorize(call, input) {
      const { row, ...request } = input
      if (!row) return prepare(accounts, call, request)
      const { target } = rowAuthority(call, input.function, row.dataset)
      return { target, run: randomUUID() }
    },
    async execute(call, input, candidate) {
      if ('intent' in candidate) return enqueue(call, candidate)
      const { request, row } = await resolveStart(call, input, true)
      return enqueue(call, {
        ...prepare(accounts, call, request, undefined, row),
        run: candidate.run,
      })
    },
  })
}

export function canRead(
  { workspace, person, agent }: Call,
  owner: string,
  target: string,
  action: string,
  connection: string,
  dataset?: string | null,
  canUndo?: boolean,
) {
  return (
    (!agent || agent.tools.functions.some((fn) => target === 'function/' + fn)) &&
    !workspace.policies('run.read', target).length &&
    (workspace.allows(person, 'run.read', target) ||
      (owner === person &&
        workspace.allows(person, 'run.start', target) &&
        workspace.allows(person, action, connection, { canUndo }) &&
        (!dataset || workspace.allows(person, 'dataset.build', 'dataset/' + dataset))))
  )
}

// Overlap spans functions and connections on the same account. An obligation
// to warn is not permission to expose every input of the previous request.
export async function priorEffects(
  call: Call,
  record: Run | Build,
  ids: string[],
  deciding = false,
) {
  const happened = await overlaps(call.tx, ids)
  const known = new Set(happened.map((item) => item.run))
  const earlier = []
  const { intent } = record
  for (const { fn, connection, action, source, ...item } of happened) {
    if (!seesSource(call, source)) continue
    const target = 'function/' + fn
    const sameQuestion =
      deciding &&
      fn === intent.function &&
      connection === intent.connection &&
      action === intent.action &&
      !call.workspace.policies('run.read', target).length &&
      Object.keys(item.input).every((k) => Object.hasOwn(intent.input, k))
    if (sameQuestion || canRead(call, item.owner, target, action, connection)) earlier.push(item)
  }
  const withheld = happened.length - earlier.length
  return {
    earlier,
    ...(withheld > 0 && { withheld }),
    settled_absent: ids.filter((id) => !known.has(id)),
  }
}

export async function visible(call: Call, id: string, lock = false) {
  const run = await findWork(call.tx, id, lock)
  requireAccess(run !== undefined)
  const target = 'function/' + run.intent.function
  requireAccess(
    seesSource(call, run.intent.row?.dataset) &&
      canRead(
        call,
        run.owner,
        target,
        run.intent.action,
        run.intent.connection,
        'plan' in run ? run.plan.dataset : null,
        'undo_action' in run ? run.undo_action !== null : undefined,
      ),
  )
  return { target, run: id, record: run }
}

export const cancel = operation({
  name: 'run.cancel',
  effect: 'write',
  input: runRef,
  output: runRef,
  async authorize(call, { run }) {
    const record = await findWork(call.tx, run, true)
    requireAccess(record !== undefined)
    const target = 'function/' + record.intent.function
    requireAccess(
      record.owner === call.person || call.workspace.allows(call.person, 'run.cancel', target),
    )
    if (call.workspace.policies('run.cancel', target).length) throw new Refusal('blocked')
    return { target, run, record }
  },
  async execute({ tx }, { run }, { record }) {
    if (!record.canceled) {
      if (
        ['succeeded', 'failed', 'canceled'].includes(record.state) ||
        ('action_state' in record && record.action_state === 'did_not_happen')
      )
        throw new Refusal('stale')
      await tx.query('update run set cancel_requested=true where id=$1', [run])
      await tx.query("update decision set state='withdrawn' where run=$1 and state='pending'", [
        run,
      ])
      await tx.query(
        "update input_request set state='withdrawn' where run=$1 and state='pending'",
        [run],
      )
      // An unknown action already ended its workflow. It needs a settlement,
      // not another attempt. In-flight actions must still record their answer.
      if (!('action_state' in record) || record.action_state !== 'unknown') await wake(tx, run)
    }
    return { run }
  },
})

export function rerun(accounts: Accounts) {
  return operation({
    name: 'run.rerun',
    description:
      'Start another run from earlier inputs. Do not use this to check or retry the original.',
    delegation: 'function',
    effect: 'external',
    input: runRef,
    output: runRef,
    async authorize(call, { run }) {
      const { record } = await visible(call, run)
      if ('plan' in record || record.intent.prompt || record.intent.row)
        throw new Refusal('blocked')
      const { intent } = record
      const next = prepare(accounts, call, { function: intent.function, input: intent.input })
      // A rerun is not permission to redirect an old request or silently
      // change what counts as overlapping. Ask for a new start in those cases.
      if (
        next.intent.prompt ||
        next.endpoint !== record.endpoint ||
        next.scope !== record.scope ||
        next.intent.connection !== intent.connection ||
        next.intent.account !== intent.account ||
        next.intent.action !== intent.action ||
        call.workspace.policies('run.rerun', next.target).length
      )
        throw new Refusal('blocked')
      return next
    },
    execute: (call, { run }, prepared) => enqueue(call, prepared, run),
  })
}

function publicRun(run: Run) {
  return {
    run: run.id,
    state: run.state,
    owner: run.owner,
    agent: run.agent,
    routine: run.routine,
    started_by: run.started_by,
    revision: run.revision,
    reason: run.reason,
    ...(run.detail !== null && { detail: run.detail }),
    ...(run.external_prior.length > 0 && { external_prior: run.external_prior }),
    ...(run.access_ended && { access_ended: run.access_ended }),
    intent: run.intent,
    ...(run.information && { information: run.information }),
    ...(run.code_step && { code_step: run.code_step }),
    ...((run.information || run.code_step) &&
      !run.intent.row && { original_input: run.original_input }),
    action: run.action_state,
    attempts: run.attempts,
    outside_id: run.outside_id,
    held_by: run.held,
    rerun_of: run.parent,
    cancel_requested: run.canceled,
  }
}

export const show = operation({
  name: 'run.show',
  description: 'Inspect the saved run, pending decisions and outside outcome by run ID.',
  delegation: 'function',
  effect: 'read',
  input: runRef,
  output: Type.Union([view, buildView]),
  // Keep the run stable until we have also read its input and decisions.
  // A worker can advance between statements at READ COMMITTED.
  authorize: (call, { run }) => visible(call, run, true),
  execute: async (call, _input, { record }) =>
    'plan' in record
      ? inspectBuild(call, record)
      : {
          ...publicRun(record),
          decisions: await history(call.tx, record.id),
          ...(record.routine &&
            record.reason === 'overlap' &&
            (await priorEffects(call, record, record.review_prior))),
        },
})
