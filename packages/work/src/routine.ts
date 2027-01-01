import { isDeepStrictEqual } from 'node:util'
import {
  audit,
  checked,
  name,
  object,
  operation,
  Refusal,
  requireAccess,
  rows,
  Type,
  Workspace,
  service,
  type Observe,
  type Snapshot,
  type Static,
  type Tx,
} from '@dipper/kernel'
import { type Accounts } from './connector.ts'
import {
  testConnectionDefinition as connection,
  actionFunction,
  testBinding,
  fn,
  routine,
  routineDefinition,
  stepFor,
  values,
  requirements,
} from './definition.ts'
import { prepare, enqueue, runRef } from './requests.ts'

const target = (r: Static<typeof routine>) => 'routine/' + r.name
const serviceName = (r: Static<typeof routine>) => r.run_as.slice('service/'.length)

const stored = object({
  routine: name,
  revision: Type.String(),
  definition: fn,
  binding: connection,
  principal: name,
})
export type Authorized = Static<typeof stored>
const select = 'select routine,revision,definition,binding,principal from routine_version'

function configured(workspace: Workspace, r: Static<typeof routine>) {
  const definition = actionFunction(workspace, 'function/' + r.function)
  if (!definition) return
  const step = stepFor(definition)
  const binding = testBinding(workspace, 'connection/' + step.connection)
  if (!binding || !workspace.get(r.run_as, service)) return
  return { definition, binding, principal: serviceName(r) }
}
function manual(workspace: Workspace, id: string) {
  const r = workspace.get(id, routineDefinition)
  return r?.overlap === 'allow' ? r : undefined
}
function routines(workspace: Workspace) {
  return workspace.snapshot.definitions
    .filter((d) => d.kind === 'routine' && 'overlap' in d && d.overlap === 'allow')
    .map((d) => checked(routine, d))
}
function canAuthorize(old: Workspace, person: string, r: Static<typeof routine>) {
  return (
    old.allows(person, 'service.act', r.run_as) && !old.policies('service.act', r.run_as).length
  )
}

export const impact = object({
  routine: name,
  run_as: Type.String(),
  work: Type.Optional(object({ definition: fn, binding: connection, principal: name })),
  result: Type.Union([
    Type.Literal('depends_on_publisher'),
    Type.Literal('authorize'),
    Type.Literal('pending'),
    Type.Literal('pause'),
    Type.Literal('remove'),
  ]),
})
export function impacts(old: Workspace, next: Workspace, person?: string) {
  const changes: Static<typeof impact>[] = []
  for (const r of routines(next)) {
    const prior = manual(old, target(r))
    const work = configured(next, r)
    if (prior && isDeepStrictEqual(prior, r) && isDeepStrictEqual(configured(old, prior), work))
      continue
    const allowed = person !== undefined && canAuthorize(old, person, r)
    changes.push({
      routine: r.name,
      run_as: r.run_as,
      ...(allowed && work && { work }),
      result:
        person === undefined
          ? 'depends_on_publisher'
          : !allowed
            ? 'pending'
            : work
              ? 'authorize'
              : 'pause',
    })
  }
  for (const r of routines(old))
    if (!manual(next, target(r)))
      changes.push({ routine: r.name, run_as: r.run_as, result: 'remove' })
  return changes
}

async function pin(tx: Tx, workspace: Workspace, r: Static<typeof routine>) {
  const work = configured(workspace, r)
  if (!work) throw new Refusal('blocked')
  await tx.query(
    `insert into routine_version(routine,revision,definition,binding,principal)
    values($1,$2,$3,$4,$5) on conflict(routine) do update set
    revision=excluded.revision,definition=excluded.definition,binding=excluded.binding,principal=excluded.principal`,
    [r.name, workspace.revision, work.definition, work.binding, work.principal],
  )
}
// Only a new installation requires this. Publishing may leave a routine paused instead.
export function checkRoutines(workspace: Workspace, observe?: Observe) {
  for (const [index, { kind, name }] of workspace.snapshot.definitions.entries()) {
    if (kind !== 'routine') continue
    observe?.({ index })
    const r = manual(workspace, 'routine/' + name)
    if (r && !configured(workspace, r)) throw new Error('Missing routine dependency')
  }
}
export async function installRoutines(tx: Tx, workspace: Workspace) {
  checkRoutines(workspace)
  for (const r of routines(workspace)) await pin(tx, workspace, r)
}

export function checkRoutineEdits(old: Workspace, next: Workspace, person: string) {
  for (const workspace of [old, next]) {
    const other = workspace === old ? next : old
    for (const r of routines(workspace)) {
      const prior = manual(other, target(r))
      if (!isDeepStrictEqual(r, prior)) {
        requireAccess(canAuthorize(old, person, r))
        if (workspace === next && !configured(next, r)) throw new Refusal('blocked')
      }
    }
  }
}

// An ordinary function publisher does not gain a service's permissions.
// No change to this routine's code means no new authorization, even if an
// administrator is publishing the unrelated change.
export async function publishRoutines(
  tx: Tx,
  old: Workspace,
  data: Snapshot,
  person: string,
  trace: string,
) {
  const next = new Workspace(data)
  for (const change of impacts(old, next, person)) {
    if (change.result === 'authorize') {
      const r = manual(next, 'routine/' + change.routine)
      if (!r) throw new Refusal('stale')
      await pin(tx, next, r)
    } else if (change.result === 'remove' || change.result === 'pause') {
      await tx.query('delete from routine_version where routine=$1', [change.routine])
    }
    await audit(
      tx,
      {
        trace,
        actor: 'person/' + person,
        operation: 'routine.update',
        target: 'routine/' + change.routine,
        revision: next.revision,
        run: null,
      },
      change.result,
    )
  }
}

function status(workspace: Workspace, r: Static<typeof routine>, pin?: Authorized) {
  const current = configured(workspace, r)
  if (
    !pin ||
    serviceName(r) !== pin.principal ||
    !isDeepStrictEqual(testBinding(workspace, 'connection/' + pin.binding.name), pin.binding)
  )
    return 'paused'
  try {
    requirements(
      workspace,
      { service: pin.principal },
      'function/' + pin.definition.name,
      stepFor(pin.definition).action,
      'connection/' + pin.binding.name,
      pin.binding.account,
    )
  } catch (error) {
    if (error instanceof Refusal) return 'paused'
    throw error
  }
  return isDeepStrictEqual(current?.definition, pin.definition) ? 'current' : 'update_waiting'
}

export const listRoutines = operation({
  name: 'routine.list',
  description:
    'Show available routines and their authorized revision. Scheduled routines start paused until enabled by a person.',
  effect: 'read',
  delegation: 'operation',
  input: object({}),
  output: Type.Array(
    object({
      routine: name,
      run_as: Type.String(),
      function: name,
      revision: Type.Union([Type.String(), Type.Null()]),
      status: Type.String(),
      schedule: Type.Optional(Type.String()),
      timezone: Type.Optional(Type.String()),
      next_at: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    }),
  ),
  authorize: () => ({ target: 'workspace/current' }),
  async execute({ workspace, person, tx }) {
    const pinned = await rows(tx, stored, select)
    const manualItems = routines(workspace)
      .filter(
        (r) =>
          (workspace.allows(person, 'routine.run', target(r)) ||
            workspace.allows(person, 'routine.read', target(r))) &&
          !workspace.policies('routine.read', target(r)).length,
      )
      .map((r) => {
        const item = pinned.find((p) => p.routine === r.name)
        return {
          routine: r.name,
          run_as: r.run_as,
          function: r.function,
          revision: item?.revision ?? null,
          status: status(workspace, r, item),
        }
      })
    return manualItems
  },
})

const ref = object({ routine: name })
export const authorizeRoutine = operation({
  name: 'routine.authorize',
  effect: 'write',
  exclusive: true,
  input: ref,
  output: ref,
  authorize({ workspace, person }, input) {
    const address = 'routine/' + input.routine
    const spec = manual(workspace, address)
    requireAccess(spec !== undefined && canAuthorize(workspace, person, spec))
    if (workspace.policies('routine.authorize', address).length) throw new Refusal('blocked')
    const work = configured(workspace, spec)
    if (!work) throw new Refusal('blocked')
    return { target: address, spec, work }
  },
  decision: ({ workspace }, _input, { spec, work }) => ({
    revision: workspace.revision,
    spec,
    work,
  }),
  async execute({ tx, workspace }, input, { spec }) {
    await pin(tx, workspace, spec)
    return input
  },
})

export function fireRoutine(accounts: Accounts) {
  return operation({
    name: 'routine.run',
    effect: 'external',
    input: object({ routine: name, input: values }),
    output: runRef,
    async authorize(call, input) {
      const { workspace, person, tx } = call
      const address = 'routine/' + input.routine
      requireAccess(workspace.allows(person, 'routine.run', address))
      if (workspace.policies('routine.run', address).length) throw new Refusal('blocked')
      const spec = manual(workspace, address)
      requireAccess(spec !== undefined)
      const [pin] = await rows(tx, stored, select + ' where routine=$1', [spec.name])
      if (!pin || status(workspace, spec, pin) === 'paused') throw new Refusal('blocked')
      const plan = prepare(accounts, call, { function: spec.function, input: input.input }, pin)
      return { ...plan, target: address, pin }
    },
    execute: (call, _input, plan) => enqueue(call, plan, null, plan.pin),
  })
}
