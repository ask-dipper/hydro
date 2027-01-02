import { createHash } from 'node:crypto'
import { reportingWindow } from '@dipper/calendar'
import {
  approvalGroups,
  name,
  object,
  Type,
  Refusal,
  requireAccess,
  type Static,
  type Workspace,
  type Subject,
} from '@dipper/kernel'
import { editable } from './editable.ts'
import { orderStream, type OrderReader } from '@dipper/connectors'

// The only supported stream fixes the columns and their meaning. A workspace
// cannot alter a query, map a new field, change a key, or select an arbitrary URL.
const column = (type: string) => object({ type: Type.Literal(type) })
export const dataset = object({
  kind: Type.Literal('dataset'),
  name,
  grain: Type.Tuple([Type.Literal('id')]),
  produced_by: Type.String({ pattern: '^function/[a-z][a-z0-9_]{0,62}$' }),
  time: Type.Literal('processed_at'),
  timezone: Type.String({ pattern: '^[A-Za-z][A-Za-z0-9_+/-]{0,63}$' }),
  currency: Type.String({ pattern: '^[A-Z]{3}$' }),
  freshness: object({
    expect_every: Type.String({ pattern: '^([1-9]|[1-9][0-9]|1[0-5][0-9]|16[0-8])h$' }),
  }),
  columns: object({
    id: column('string'),
    processed_at: column('timestamp'),
    updated_at: column('timestamp'),
    cancelled_at: column('timestamp'),
    channel: column('string'),
    subtotal: column('decimal'),
    currency: column('string'),
  }),
})
export const datasetDefinition = Type.Union([dataset, editable])
export function builtDataset(workspace: Workspace, target: string) {
  const data = workspace.get(target, datasetDefinition)
  return data && 'produced_by' in data ? data : undefined
}
export const pipeline = object({
  kind: Type.Literal('function'),
  name,
  effect: Type.Literal('write'),
  outputs: Type.Tuple([Type.String({ pattern: '^dataset/[a-z][a-z0-9_]{0,62}$' })]),
  partition: object({ by: Type.Literal('day') }),
  steps: Type.Tuple([
    object({ id: name, operation: Type.Literal(orderStream.operation), connection: name }),
  ]),
})

export const date = Type.String({ pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' })
export const period = object({ from: date, until: date })
export const buildInput = object({ function: name, ...period.properties })
export type Source = { reader: OrderReader; shopId: string }
export type Sources = ReadonlyMap<string, Source>

export function window(input: Static<typeof period>, timezone: string) {
  try {
    const dates = reportingWindow(input.from, input.until, timezone)
    const first = Date.parse(dates.start)
    const end = Date.parse(dates.end)
    const now = Date.now()
    if (end > now || first < now - 60 * 86400000 || end - first > 14 * 86400000)
      throw new RangeError()
    return dates
  } catch {
    throw new Refusal('invalid_input')
  }
}

export function datasetFor(workspace: Workspace, definition: Static<typeof pipeline>) {
  const data = builtDataset(workspace, definition.outputs[0])
  if (!data || data.produced_by !== 'function/' + definition.name) throw new Refusal('blocked')
  return data
}

export function contract(
  definition: Static<typeof pipeline>,
  data: Static<typeof dataset>,
  account: string,
  source: Source,
) {
  const step = definition.steps[0]
  // Fixed tuple, not object iteration order: SQL jsonb and Git have different key orders.
  // A new meaning for a column requires a new producer even if the type is unchanged.
  const producer = createHash('sha256')
    .update(
      JSON.stringify([
        orderStream.contract,
        definition.name,
        step.operation,
        step.connection,
        account,
        source.shopId,
        data.name,
        data.timezone,
        data.currency,
      ]),
    )
    .digest('hex')
  return { producer, account, dataset: data.name, timezone: data.timezone, currency: data.currency }
}

export function buildAccess(
  workspace: Workspace,
  principal: Subject,
  fn: string,
  link: string,
  output: string,
) {
  const grants = [
    ['run.start', 'function/' + fn],
    [orderStream.operation, link],
    ['dataset.build', output],
  ] as const
  const approvals = new Set<string>()
  for (const [operation, target] of grants) {
    requireAccess(workspace.allows(principal, operation, target))
    for (const { rule } of workspace.policies(operation, target)) {
      if ('block' in rule) throw new Refusal('blocked')
      for (const g of approvalGroups(rule)) approvals.add(g)
    }
  }
  return [...approvals].sort()
}
