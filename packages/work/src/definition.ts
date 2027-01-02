import { standardActions, standardConnectors, orderStream } from '@hydro/connectors'
import {
  Type,
  agentDefinition,
  approvalGroups,
  contextDefinition,
  checked,
  name,
  object,
  Refusal,
  requireAccess,
  validateSnapshot,
  Workspace,
  type Observe,
  type PolicyContext,
  type Snapshot,
  type Subject,
  type Tx,
  type Static,
  type TSchema,
} from '@hydro/kernel'

import { isDay, reportingWindow } from '@hydro/calendar'
import { dataset, datasetDefinition, datasetFor, pipeline } from './pipeline.ts'
import { actsOn, checkBinding } from './record-contract.ts'
import { validateEditable } from './editable.ts'
import { checkRecordShapes } from './record-store.ts'

const positive = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
const field = Type.Union([
  object({ type: Type.Literal('string'), minLength: positive, maxLength: positive }),
  object({
    type: Type.Literal('integer'),
    minimum: Type.Integer({ minimum: Number.MIN_SAFE_INTEGER }),
    maximum: Type.Integer({ maximum: Number.MAX_SAFE_INTEGER }),
  }),
  object({ type: Type.Literal('date') }),
])
const fields = Type.Record(name, field, {
  additionalProperties: false,
  minProperties: 1,
  maxProperties: 32,
})
const form = object({
  type: Type.Literal('object'),
  properties: fields,
  required: Type.Array(name, { uniqueItems: true }),
})
export const inputStep = object({
  id: name,
  input: object({
    ask: Type.String({ minLength: 1, maxLength: 512, pattern: '\\S' }),
    from: Type.String({ pattern: '^(person|group)/[a-z][a-z0-9_]{0,62}$' }),
    expires_in: Type.String({ pattern: '^[1-9][0-9]{0,5}[smhd]$' }),
    schema: form,
  }),
})
const hostname = Type.String({
  pattern: '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$',
  maxLength: 253,
})
export const codeStep = object({
  id: name,
  code: Type.String({ minLength: 1, maxLength: 32768, pattern: '\\S' }),
  output: form,
  network: Type.Optional(Type.Array(hostname, { minItems: 1, maxItems: 8, uniqueItems: true })),
  limits: Type.Optional(
    object({
      cpu_seconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 60 })),
      memory_mb: Type.Optional(Type.Integer({ minimum: 32, maximum: 512 })),
      disk_mb: Type.Optional(Type.Integer({ minimum: 1, maximum: 64 })),
      timeout_ms: Type.Optional(Type.Integer({ minimum: 250, maximum: 30000 })),
      max_pids: Type.Optional(Type.Integer({ minimum: 8, maximum: 64 })),
      max_output_bytes: Type.Optional(Type.Integer({ minimum: 256, maximum: 65536 })),
    }),
  ),
})
const standardActionMap = new Map<string, (typeof standardActions)[number]>(
  standardActions.map((item) => [item.action, item]),
)
const stepSchema = object({
  id: name,
  action: Type.Union([
    Type.String({ pattern: '^test\\.[a-z][a-z0-9_]{0,62}$' }),
    ...standardActions.map(({ action }) => Type.Literal(action)),
  ]),
  connection: name,
})
export const eligibilityCheck = Type.Literal('shopify.refundable_balance')
export const fn = object({
  kind: Type.Literal('function'),
  name,
  effect: Type.Literal('external'),
  acts_on: Type.Optional(actsOn),
  eligible_when: Type.Optional(eligibilityCheck),
  input: form,
  steps: Type.Union([
    Type.Tuple([stepSchema]),
    Type.Tuple([inputStep, stepSchema]),
    Type.Tuple([codeStep, stepSchema]),
  ]),
})
export const functionDefinition = Type.Union([fn, pipeline])
export function actionFunction(workspace: Workspace, target: string) {
  const definition = workspace.get(target, functionDefinition)
  return definition?.effect === 'external' ? definition : undefined
}

export const testConnectionDefinition = object({
  kind: Type.Literal('connection'),
  name,
  connector: Type.Literal('test'),
  account: name,
})
export const connection = Type.Union([
  testConnectionDefinition,
  object({
    kind: Type.Literal('connection'),
    name,
    connector: Type.Union(standardConnectors.map(({ connector }) => Type.Literal(connector))),
    account: name,
  }),
])

// Neither a function edit nor an account alias shared with another connector
// can turn a read-only binding into an action destination.
export function testBinding(workspace: Workspace, target: string) {
  const binding = workspace.get(target, connection)
  return binding?.connector === 'test' ? binding : undefined
}
export function actionBinding(workspace: Workspace, target: string, actionName: string) {
  const binding = workspace.get(target, connection)
  if (!binding) return undefined
  if (actionName.startsWith('test.')) return binding.connector === 'test' ? binding : undefined
  const standard = standardActionMap.get(actionName)
  return standard && binding.connector === standard.connector ? binding : undefined
}

const action = object({
  kind: Type.Literal('test_action'),
  name,
  overlap: Type.Array(name, { minItems: 1, uniqueItems: true }),
  remembered_seconds: Type.Union([Type.Null(), Type.Integer({ minimum: 1, maximum: 86400 })]),
})
export const routine = object({
  kind: Type.Literal('routine'),
  name,
  function: name,
  trigger: object({ manual: Type.Literal(true) }),
  run_as: Type.String({ pattern: '^service/[a-z][a-z0-9_]{0,62}$' }),
  overlap: Type.Literal('allow'),
})
export const routineDefinition = routine

const kinds = new Map<string, TSchema>([
  ['routine', routineDefinition],
  ['agent', agentDefinition],
  ['context', contextDefinition],
  ['function', functionDefinition],
  ['dataset', datasetDefinition],
  ['connection', connection],
  ['test_action', action],
])
const scalar = Type.Union([
  Type.Integer({ minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }),
  Type.String({ maxLength: 4096 }),
])
export const values = Type.Record(name, scalar, { additionalProperties: false, maxProperties: 32 })
export const invocation = object({ function: name, input: values })

export function stepFor(definition: Static<typeof fn>) {
  const { steps } = definition
  return steps.length === 2 ? steps[1] : steps[0]
}
export function promptFor({ steps }: Static<typeof fn>) {
  return steps.length === 2 && 'input' in steps[0] ? steps[0] : undefined
}
export function codeFor({ steps }: Static<typeof fn>) {
  return steps.length === 2 && 'code' in steps[0] ? steps[0] : undefined
}
export function lifetime(duration: string) {
  const n = Number(duration.slice(0, -1))
  switch (duration.slice(-1)) {
    case 's':
      return n
    case 'm':
      return n * 60
    case 'h':
      return n * 3600
    case 'd':
      return n * 86400
    default:
      throw new Error('Invalid duration')
  }
}

function validateForm({ properties, required }: Static<typeof form>) {
  if (
    Object.keys(properties).length !== required.length ||
    required.some((k) => !Object.hasOwn(properties, k))
  )
    throw new Error('Every field must be required')
  for (const field of Object.values(properties)) {
    if (field.type === 'date') continue
    if (
      field.type === 'integer'
        ? field.minimum > field.maximum ||
          !Number.isSafeInteger(field.minimum) ||
          !Number.isSafeInteger(field.maximum)
        : field.minLength > field.maxLength || field.maxLength > 4096
    )
      throw new Error('Invalid field bounds')
  }
}
function fits(rule: Static<typeof field>, value: unknown) {
  if (rule.type === 'date') return isDay(value)
  if (rule.type === 'integer')
    return typeof value === 'number' && value >= rule.minimum && value <= rule.maximum
  return (
    typeof value === 'string' && value.length >= rule.minLength && value.length <= rule.maxLength
  )
}
export function validateInput(
  { properties, required }: Static<typeof form>,
  input: Static<typeof values>,
) {
  if (required.length !== Object.keys(input).length) throw new Refusal('invalid_input')
  for (const key of required) {
    const field = properties[key]
    if (!field || !Object.hasOwn(input, key) || !fits(field, input[key]))
      throw new Refusal('invalid_input')
  }
}

function declaredAction(workspace: Workspace, step: Static<typeof stepSchema>) {
  const standard = standardActionMap.get(step.action)
  if (standard) {
    return {
      overlap: [...standard.overlap],
      remembered_seconds: standard.rememberedSeconds,
      undo: standard.undo,
    }
  }
  const declaration = workspace.get('test_action/' + step.action.slice('test.'.length), action)
  if (!declaration) throw new Error('Missing action')
  return { ...declaration, undo: 'none' as const }
}

// Compile only the small supported subset. A workspace cannot inject executable schema
// extensions, network destinations or a custom request builder.
export function definitions(raw: unknown, observe?: Observe) {
  const data = validateSnapshot(raw, kinds, observe)
  const workspace = new Workspace(data)
  for (const [index, item] of data.definitions.entries()) {
    observe?.({ index })
    if (item.kind === 'routine') {
      const manual = checked(routine, item)
      if (actionFunction(workspace, 'function/' + manual.function)?.acts_on)
        throw new Error('A manual routine cannot supply a record')
    }
    if (item.kind === 'dataset' && 'editable' in item) {
      validateEditable(item)
      continue
    }
    if (item.kind === 'dataset') {
      const output = checked(dataset, item)
      const producer = workspace.get(output.produced_by, functionDefinition)
      if (producer?.effect !== 'write' || producer.outputs[0] !== 'dataset/' + output.name)
        throw new Error('Missing or incompatible producer')
      reportingWindow('2026-01-01', '2026-01-02', output.timezone)
    }
    if (item.kind !== 'function') continue
    const definition = checked(functionDefinition, item)
    if (definition.effect === 'write') {
      datasetFor(workspace, definition)
      const source = workspace.get('connection/' + definition.steps[0].connection, connection)
      if (source?.connector !== orderStream.connector) throw new Error('Missing source')
      continue
    }
    const step = stepFor(definition)
    const { properties, required } = definition.input
    const spec = declaredAction(workspace, step)
    const prompt = promptFor(definition)
    const code = codeFor(definition)
    const combinedProperties = {
      ...properties,
      ...(prompt ? prompt.input.schema.properties : {}),
      ...(code ? code.output.properties : {}),
    }
    validateForm(definition.input)
    if (step.action === 'shopify.add_tag') {
      const orderField = combinedProperties['order_id']
      const tagField = combinedProperties['tag']
      if (orderField?.type !== 'string' || tagField?.type !== 'string')
        throw new Error('Invalid standard action input')
    } else if (step.action === 'shopify.refund') {
      const orderField = combinedProperties['order_id']
      const amountField = combinedProperties['amount_cents']
      if (orderField?.type !== 'string' || amountField?.type !== 'integer')
        throw new Error('Invalid standard action input')
    }
    if (
      definition.eligible_when === 'shopify.refundable_balance' &&
      step.action !== 'shopify.refund'
    )
      throw new Error('Eligibility check does not match step action')
    if (definition.acts_on)
      checkBinding(
        workspace,
        definition.acts_on,
        properties,
        spec.overlap,
        prompt?.input.schema.required ?? [],
      )
    if (spec.overlap.some((k) => !required.includes(k))) throw new Error('Invalid overlap fields')
    if (prompt) {
      const { schema, expires_in } = prompt.input
      validateForm(schema)
      if (
        prompt.id === step.id ||
        lifetime(expires_in) > 604800 ||
        schema.required.length + required.length > 32 ||
        schema.required.some((k) => Object.hasOwn(properties, k))
      )
        throw new Error('Invalid input step')
    }
    if (code) {
      validateForm(code.output)
      if (
        code.id === step.id ||
        code.output.required.length + required.length > 32 ||
        code.output.required.some((k) => Object.hasOwn(properties, k))
      )
        throw new Error('Invalid code step')
    }
  }
  contracts(data, observe)
  return data
}

function contracts(data: Snapshot, observe?: Observe) {
  const current = new Workspace(data)
  const signatures = new Map<string, string>()
  for (const [index, entry] of data.definitions.entries()) {
    observe?.({ index })
    if (entry.kind !== 'function') continue
    const fnDef = checked(functionDefinition, entry)
    if (fnDef.effect !== 'external') continue
    const step = stepFor(fnDef)
    const fields = declaredAction(current, step)
      .overlap.toSorted()
      .map((field) => [field, fnDef.input.properties[field]?.type])
    const signature = JSON.stringify(fields)
    const prior = signatures.get(step.action)
    if (prior && prior !== signature) throw new Error('Incompatible overlap field types')
    signatures.set(step.action, signature)
  }
  return signatures
}

export async function checkContracts(tx: Tx, data: Snapshot, pin = false) {
  await checkRecordShapes(tx, data)
  for (const [action, fields] of contracts(data)) {
    if (pin)
      await tx.query('insert into overlap_contract values($1,$2) on conflict do nothing', [
        action,
        fields,
      ])
    const conflict = await tx.query(
      'select 1 from overlap_contract where action=$1 and fields<>$2',
      [action, fields],
    )
    if (conflict.rowCount) throw new Refusal('blocked')
  }
}

export function plan(
  workspace: Workspace,
  person: Subject,
  request: Static<typeof invocation>,
  pinned?: Static<typeof fn>,
  rowDataset?: string,
  caller: 'person' | 'agent' | 'service' = typeof person === 'string' ? 'person' : 'service',
) {
  const target = 'function/' + request.function
  requireAccess(workspace.allows(person, 'run.start', target))
  const definition = pinned ?? actionFunction(workspace, target)
  requireAccess(definition !== undefined && definition.name === request.function)
  const step = stepFor(definition)
  const link = 'connection/' + step.connection
  const declaration = declaredAction(workspace, step)
  const canUndo = declaration.undo !== 'none'
  requireAccess(workspace.allows(person, step.action, link, { canUndo }))
  const binding = actionBinding(workspace, link, step.action)
  if (!binding) throw new Refusal('blocked')
  if (definition.acts_on?.dataset !== rowDataset) throw new Refusal('blocked')
  validateInput(definition.input, request.input)
  const prompt = promptFor(definition)
  const code = codeFor(definition)
  const hasNetwork = Boolean(code?.network?.length)
  const { approvals, confirm } = requirements(
    workspace,
    person,
    target,
    step.action,
    link,
    binding.account,
    {
      subject: person,
      caller,
      canUndo,
      input: request.input,
    },
    hasNetwork,
  )
  return {
    target,
    action: step.action,
    connection: link,
    connector: binding.connector,
    account: binding.account,
    approvals,
    confirm,
    declaration,
    undo: declaration.undo,
    ...(definition.eligible_when && { eligible_when: definition.eligible_when }),
    ...(prompt && { prompt }),
    ...(code && { code }),
  }
}

// The step itself is pinned. Its authority, the account and all applicable policy are live.
export function requirements(
  workspace: Workspace,
  person: Subject,
  target: string,
  action: string,
  link: string,
  account: string,
  context?: PolicyContext,
  hasNetwork = false,
) {
  requireAccess(
    workspace.allows(person, 'run.start', target) &&
      workspace.allows(person, action, link, { canUndo: context?.canUndo }) &&
      (!hasNetwork || workspace.allows(person, 'network.egress', target)),
  )
  const current = actionBinding(workspace, link, action)
  if (!current || current.account !== account) throw new Refusal('blocked')
  const ctx: PolicyContext = {
    subject: person,
    caller: typeof person === 'string' ? 'person' : 'service',
    ...context,
  }
  const policies = [
    ...workspace.policies('run.start', target, ctx),
    ...workspace.policies(action, link, ctx),
    ...(hasNetwork ? workspace.policies('network.egress', target, ctx) : []),
  ]
  const approvals = new Set<string>()
  let confirm = false
  for (const { rule } of policies) {
    if ('block' in rule) throw new Refusal('blocked')
    if ('require_confirmation' in rule) confirm = true
    for (const g of approvalGroups(rule)) approvals.add(g)
  }
  return { approvals: [...approvals].sort(), confirm }
}
