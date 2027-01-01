import { orderStream } from '@dipper/connectors'
import { randomUUID } from 'node:crypto'
import {
  checked,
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
import { plan, planSchema, current } from '@dipper/publication'
import { connection, functionDefinition } from './definition.ts'
import {
  buildAccess,
  buildInput,
  contract,
  builtDataset,
  datasetFor,
  window,
  type Sources,
} from './pipeline.ts'
import {
  decisionRow,
  history,
  intent,
  maybeId,
  maybeText,
  runState,
  type Run,
  findRun,
} from './store.ts'

const manifest = object({
  id: uuid,
  owner: name,
  agent: maybeText,
  agent_grant: maybeId,
  revision: Type.String(),
  state: runState,
  reason: maybeText,
  authority_lost: Type.Boolean(),
  access_ended: maybeText,
  canceled: Type.Boolean(),
  intent,
  plan: planSchema,
  attempts: Type.Integer(),
  publication: maybeId,
})
export type Build = Static<typeof manifest>

// Resolve exactly one current pipeline. Keep source secrets out of the plan,
// the audit, the inbox, and even the durable workflow arguments.
export function resolvePipeline(workspace: Workspace, fn: string, sources: Sources) {
  const definition = workspace.get('function/' + fn, functionDefinition)
  requireAccess(definition?.effect === 'write')
  const output = datasetFor(workspace, definition)
  const step = definition.steps[0]
  const link = 'connection/' + step.connection
  const binding = workspace.get(link, connection)
  if (binding?.connector !== orderStream.connector) throw new Refusal('blocked')
  const account = binding.account
  const source = sources.get(account)
  if (!source) throw new Refusal('build_unavailable')
  return { link, source, output, contract: contract(definition, output, account, source) }
}

function prepare(call: Call, input: Static<typeof buildInput>, sources: Sources) {
  const target = 'function/' + input.function
  const { workspace, person } = call
  requireAccess(workspace.allows(person, 'run.start', target))
  if (call.agent) requireAccess(call.agent.tools.functions.includes(input.function))
  const definition = workspace.get(target, functionDefinition)
  requireAccess(definition?.effect === 'write')
  const approvals = buildAccess(
    workspace,
    person,
    input.function,
    'connection/' + definition.steps[0].connection,
    definition.outputs[0],
  )
  const work = resolvePipeline(workspace, input.function, sources)
  const period = window(input, work.output.timezone)
  const { dataset, timezone, currency, account } = work.contract
  const { from, until } = period
  const intent = {
    function: input.function,
    action: definition.steps[0].operation,
    connection: work.link,
    account,
    input: { dataset, from, until, timezone, currency },
  }
  return { target, intent, request: { ...work.contract, from, until }, period, approvals }
}

export function previewBuild(sources: Sources) {
  return operation({
    name: 'dataset.preview',
    description:
      'Check a synthetic order load without reading or publishing. Use local dates and an exclusive until date.',
    delegation: 'function',
    effect: 'read',
    input: buildInput,
    output: object({
      intent,
      start: Type.String(),
      end: Type.String(),
      approvals: Type.Array(Type.String()),
      effect: Type.Literal('write'),
      undo: Type.Literal('none'),
    }),
    authorize: (call, input) => prepare(call, input, sources),
    execute: (_call, _input, { intent, period, approvals }) => ({
      intent,
      start: period.start,
      end: period.end,
      approvals,
      effect: 'write' as const,
      undo: 'none' as const,
    }),
  })
}

export function startBuild(sources: Sources) {
  return operation({
    name: 'dataset.build',
    description:
      'Request a test pipeline for 1 to 14 complete local days, until exclusive. Replaces those days. Check run.show for publication.',
    delegation: 'function',
    effect: 'write',
    input: buildInput,
    output: object({ run: uuid }),
    authorize: (call, input) => ({ ...prepare(call, input, sources), run: randomUUID() }),
    async execute({ tx, workspace, person, agent }, _input, { run, intent, request }) {
      const planned = await plan(tx, request)
      await tx.query(
        'insert into run(id,owner,work_revision,agent,agent_grant) values($1,$2,$3,$4,$5)',
        [run, person, workspace.revision, agent?.agent ?? null, agent?.grant ?? null],
      )
      await tx.query('insert into dataset_build(run,intent,plan) values($1,$2,$3)', [
        run,
        intent,
        planned,
      ])
      await tx.query("insert into outbox(run,kind) values ($1,'start')", [run])
      return { run }
    },
  })
}

export async function findBuild(tx: Tx, id: string, lock = false) {
  const [build] = await rows(
    tx,
    manifest,
    `
   select r.id,r.owner,r.agent,r.agent_grant,r.work_revision as revision,r.state,r.reason,
     r.authority_lost,r.access_ended,r.cancel_requested as canceled,b.intent,b.plan,b.attempts,b.publication
   from run r join dataset_build b on b.run=r.id where r.id=$1` +
      (lock ? ' for no key update of r,b' : ''),
    [id],
  )
  return build
}

export async function findWork(tx: Tx, id: string, lock = false): Promise<Run | Build | undefined> {
  return (await findRun(tx, id, lock)) ?? findBuild(tx, id, lock)
}

const rowCount = object({ count: Type.Integer() })
export const buildView = object({
  run: uuid,
  owner: name,
  agent: maybeText,
  revision: Type.String(),
  state: runState,
  reason: maybeText,
  access_ended: Type.Optional(Type.String()),
  intent,
  attempts: Type.Integer(),
  cancel_requested: Type.Boolean(),
  decisions: Type.Array(decisionRow),
  publication: maybeId,
  replaces: maybeId,
  rows: Type.Union([Type.Integer(), Type.Null()]),
})

// A build sees every row. Reading the counts is a separate disclosure,
// checked against today's rules even for the person who requested it.
function unrestricted(workspace: Workspace, person: string, target: string) {
  const { columns, hiddenChannels } = workspace.dataLimits(person, target)
  return columns.length === 0 && hiddenChannels.length === 0
}

export async function inspectBuild({ tx, workspace, person }: Call, b: Build) {
  const { id, owner, agent, revision, state, reason, intent, attempts, canceled, publication } = b
  const [count] =
    publication && unrestricted(workspace, person, 'dataset/' + b.plan.dataset)
      ? await rows(tx, rowCount, 'select orders as count from publication where id=$1', [
          publication,
        ])
      : []
  return {
    run: id,
    owner,
    agent,
    revision,
    state,
    reason,
    intent,
    attempts,
    ...(b.access_ended && { access_ended: b.access_ended }),
    cancel_requested: canceled,
    publication,
    replaces: b.plan.replaces,
    rows: count?.count ?? null,
    decisions: await history(tx, id),
  }
}

const day = object({
  day: Type.String(),
  source: uuid,
  run: uuid,
  revision: Type.String(),
  observed_at: Type.String(),
  rows: Type.Integer(),
  stale: Type.Boolean(),
})
const snapshot = object({
  publication: maybeId,
  dataset: name,
  producer: Type.String(),
  timezone: Type.String(),
  currency: Type.String(),
  days: Type.Array(day),
  more: Type.Boolean(),
})

// A count and a page of raw rows both require the whole dataset.
export function inspection({ workspace, person }: Call, requested: string, sources: Sources) {
  const target = 'dataset/' + requested
  requireAccess(
    workspace.allows(person, 'dataset.inspect', target) && unrestricted(workspace, person, target),
  )
  const data = builtDataset(workspace, target)
  requireAccess(data !== undefined)
  if (
    workspace.policies('dataset.inspect', target).length ||
    workspace.policies('dataset.show', target).length
  )
    throw new Refusal('blocked')
  const { contract, link } = resolvePipeline(
    workspace,
    data.produced_by.slice('function/'.length),
    sources,
  )
  return { target, contract, link, hours: parseInt(data.freshness.expect_every, 10) }
}

// No unfiltered row counts for someone with a restricted view.
export function showDataset(sources: Sources) {
  return operation({
    name: 'dataset.show',
    description:
      'Inspect the active test publication and recent days, including unfiltered counts. Requires dataset.inspect.',
    effect: 'read',
    delegation: 'operation',
    input: object({ dataset: name }),
    output: snapshot,
    authorize: (call, { dataset }) => inspection(call, dataset, sources),
    async execute({ tx }, _input, { contract, hours }) {
      const { dataset, producer, timezone, currency } = contract
      const served = await current(tx, dataset, producer)
      const publication = served?.account === contract.account ? served.id : null
      const days = await rows(
        tx,
        day,
        `
       select d.day::text,d.source,p.run,p.revision,d.observed_at::text,d.orders as rows,
         d.observed_at + $2*interval '1 hour'<statement_timestamp() as stale
       from publication_day d join publication p on p.id=d.source
       where d.publication=$1 order by day desc limit 61`,
        [publication, hours],
      )
      return checked(snapshot, {
        dataset,
        producer,
        timezone,
        currency,
        publication,
        days: days.slice(0, 60),
        more: days.length > 60,
      })
    },
  })
}
