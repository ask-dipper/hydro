import {
  mayCall,
  object,
  Refusal,
  requireAccess,
  Type,
  type Call,
  type Static,
} from '@dipper/kernel'
import { actionFunction, invocation, stepFor, requirements, testBinding } from './definition.ts'
import { rowRef, type RowPin } from './record-contract.ts'
import { latest, lockRecords } from './record-store.ts'
import { accessRecord } from './records.ts'

export const startInput = object({ ...invocation.properties, row: Type.Optional(rowRef) })

// A reader of a run, settlement or overlap warning can learn values from
// a past version. Losing even one column hides the whole saved request.
export function seesSource(call: Call, dataset?: string | null) {
  if (!dataset) return true
  try {
    if (call.agent && !mayCall(call.agent, 'record.history')) return false
    accessRecord(call, dataset, 'record.history')
    return true
  } catch (error) {
    if (error instanceof Refusal) return false
    throw error
  }
}

export function mayBind(call: Call, dataset: string) {
  const target = 'dataset/' + dataset
  return (
    seesSource(call, dataset) &&
    call.workspace.allows(call.person, 'record.act', target) &&
    !call.workspace.policies('record.act', target).length
  )
}

// The version and trace identify an immutable, fully validated decision.
// A subsequent workspace commit must not swap in a new function or prompt.
// Listing takes no locks across datasets. Take the writer lock for an
// actual decision, input or sending reservation and hold it through commit.
export async function currentMark(call: Call, row: RowPin, lock: boolean) {
  const { definition } = accessRecord(call, row.dataset, 'record.history')
  if (lock) await lockRecords(call.tx, definition)
  const current = await latest(call.tx, row.dataset, row.record)
  return (
    current.version === row.version &&
    current.trace === row.trace &&
    current.decided &&
    current.changed_by === row.marked_by
  )
}

export async function recheckRow(call: Call, row: RowPin, lock: boolean) {
  requireAccess(mayBind(call, row.dataset))
  if (!(await currentMark(call, row, lock))) throw new Refusal('stale')
}

// The caller must still be entitled to a receipt. Whether this version
// is *still current* is a separate condition on a new request only.
export function rowAuthority(call: Call, fn: string, dataset: string) {
  const { workspace, person, agent } = call
  const target = 'function/' + fn
  requireAccess(
    workspace.allows(person, 'run.start', target) && (!agent || mayCall(agent, 'run.start', fn)),
  )
  const action = actionFunction(workspace, target)
  requireAccess(action?.acts_on?.dataset === dataset && mayBind(call, dataset))
  const step = stepFor(action)
  const link = 'connection/' + step.connection
  requireAccess(workspace.allows(person, step.action, link))
  const binding = testBinding(workspace, link)
  if (!binding) throw new Refusal('blocked')
  requirements(workspace, person, target, step.action, link, binding.account)
  return { target, action, where: action.acts_on.where }
}

export async function resolveStart(
  call: Call,
  { row, ...request }: Static<typeof startInput>,
  lock: boolean,
) {
  if (!row) return { request }
  if (Object.keys(request.input).length) throw new Refusal('invalid_input')
  const { action, where } = rowAuthority(call, request.function, row.dataset)
  const { definition } = accessRecord(call, row.dataset, 'record.get')
  if (lock) await lockRecords(call.tx, definition)
  const current = await latest(call.tx, row.dataset, row.record)
  if (current.version !== row.version) throw new Refusal('stale')
  if (!current.decided || Object.entries(where).some(([k, v]) => current.values[k] !== v))
    throw new Refusal('blocked', 'record_decision')
  const pin = { ...row, marked_by: current.changed_by, trace: current.trace }
  const input: Record<string, string | number> = {}
  for (const key of action.input.required) {
    const value = current.values[key]
    if (value === undefined) throw new Refusal('blocked')
    input[key] = value
  }
  return { request: { ...request, input }, row: pin }
}
