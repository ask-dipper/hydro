import {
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
} from '@dipper/kernel'
import { seesSource } from './record-source.ts'
import { canRead, runRef, visible } from './requests.ts'
import { actionState, maybeId, maybeText, runState, owner } from './store.ts'

const workspace = 'workspace/current'
const limit = Type.Optional(Type.Integer({ minimum: 1, maximum: 100 }))
const summary = {
  run: uuid,
  owner,
  function: name,
  at: Type.String(),
  state: runState,
  action: Type.Union([actionState, Type.Null()]),
  reason: maybeText,
}

function unblocked(call: Call, operation: string, target: string) {
  if (call.workspace.policies(operation, target).length) throw new Refusal('blocked')
}

export const listRuns = operation({
  name: 'run.list',
  description: 'List recent runs visible to the caller.',
  delegation: 'operation',
  effect: 'read',
  input: object({ function: Type.Optional(name), limit }),
  output: Type.Array(object(summary)),
  authorize(call) {
    unblocked(call, 'run.list', workspace)
    return { target: workspace }
  },
  async execute(call, input) {
    const items = []
    let cursor: string | null = null
    const size = input.limit ?? 50
    for (;;) {
      const page: Static<typeof candidate>[] = await rows(
        call.tx,
        candidate,
        `
        select r.id as run,coalesce('service/'||r.service,r.owner) as owner,a.intent->>'function' as function,r.created_at::text as at,
          r.state,a.state as action,r.reason,a.intent->>'action' as operation,
          a.intent->>'connection' as connection,a.intent->'row'->>'dataset' as source,case when a.state is null then a.intent->'input'->>'dataset' end as dataset from run r join (
            select run,intent,state from action_record
            union all select run,intent,null::text as state from dataset_build
          ) a on a.run=r.id
        where ($1::text is null or a.intent->>'function'=$1)
          and ($2::uuid is null or (r.created_at,r.id)<(select created_at,id from run where id=$2))
        order by r.created_at desc,r.id desc limit 100`,
        [input.function ?? null, cursor],
      )
      for (const { operation, connection, dataset, source, ...summary } of page) {
        if (
          seesSource(call, source) &&
          canRead(
            call,
            summary.owner,
            'function/' + summary.function,
            operation,
            connection,
            dataset,
          )
        )
          items.push(summary)
        if (items.length === size) return items
        cursor = summary.run
      }
      if (page.length < 100) return items
    }
  },
})
const candidate = object({
  ...summary,
  operation: Type.String(),
  connection: Type.String(),
  dataset: maybeText,
  source: maybeText,
})

const event = object({
  id: Type.String(),
  at: Type.String(),
  trace: uuid,
  actor: maybeText,
  represented: maybeText,
  grant_id: maybeId,
  operation: Type.String(),
  target: maybeText,
  revision: maybeText,
  run: maybeId,
  outcome: Type.String(),
  repeat_of: maybeId,
})
const query = object({
  run: Type.Optional(uuid),
  trace: Type.Optional(uuid),
  limit,
  before: Type.Optional(Type.String({ pattern: '^[1-9][0-9]{0,17}$' })),
})

export const listEvents = operation({
  name: 'audit.list',
  effect: 'read',
  input: query,
  output: Type.Array(event),
  async authorize(call, { run }) {
    const target = run ? 'run/' + run : workspace
    unblocked(call, 'audit.list', workspace)
    if (run) {
      const source = await visible(call, run)
      unblocked(call, 'audit.list', source.target)
      return { target, run }
    }
    requireAccess(call.workspace.allows(call.person, 'audit.read', workspace))
    return { target }
  },
  execute({ tx }, { run, trace, before, limit }) {
    return rows(
      tx,
      event,
      `select id::text,at::text,trace,actor,represented,grant_id,operation,target,revision,run,outcome,repeat_of
      from audit_event e where ($1::uuid is null or run=$1) and ($2::uuid is null or trace=$2)
      and ($3::bigint is null or e.id<$3) order by e.id desc limit $4`,
      [run ?? null, trace ?? null, before ?? null, limit ?? 50],
    )
  },
})

const timing = object({
  trace: uuid,
  operation: Type.String(),
  started: Type.String(),
  duration_ms: Type.Number(),
  outcome: Type.String(),
  attempt: Type.Union([Type.Integer(), Type.Null()]),
})

// A trace ID is a filter, never a grant. This reads only the same run the
// caller may inspect now. Use audit.list for durable evidence of decisions.
export const trace = operation({
  name: 'trace',
  effect: 'read',
  input: runRef,
  output: Type.Array(timing),
  async authorize(call, { run }) {
    const source = await visible(call, run)
    unblocked(call, 'trace', workspace)
    unblocked(call, 'trace', source.target)
    return { target: 'run/' + run, run }
  },
  execute({ tx }, { run }) {
    return rows(
      tx,
      timing,
      `select trace,operation,started::text,duration_ms,outcome,attempt
      from diagnostic where run=$1 order by diagnostic.started desc limit 100`,
      [run],
    )
  },
})
