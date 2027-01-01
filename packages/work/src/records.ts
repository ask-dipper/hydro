import { randomUUID } from 'node:crypto'
import {
  mayCall,
  name,
  object,
  operation,
  Refusal,
  requireAccess,
  Type,
  uuid,
  type Call,
  type Static,
} from '@dipper/kernel'
import { accepts, editable, type Editable } from './editable.ts'
import { version as revision } from './patch.ts'
import { datasetDefinition } from './pipeline.ts'
import { changeRecord, newRecord, restoreRecord, submitted, version } from './record-edit.ts'
import {
  append,
  historical,
  latest,
  lockRecords,
  receipt,
  saved,
  search,
  stateOf,
  taken,
  versions,
} from './record-store.ts'

const ref = { dataset: name, record: uuid }
const write = { dataset: name, revision }
const edit = object({ record: uuid, base: version, fields: submitted })
const limit = Type.Optional(Type.Integer({ minimum: 1, maximum: 20 }))

export { access as accessRecord }
function access({ workspace, person, agent }: Call, dataset: string, op: string) {
  const target = 'dataset/' + dataset
  // Until there is column-safe conflict reporting, require a complete view,
  // even on a receipt replay. A narrower view must withhold history too.
  const ops = new Set(['record.get', op])
  if (op === 'record.decide') ops.add('record.update')
  requireAccess(!agent || mayCall(agent, 'record.get'))
  for (const operation of ops) {
    requireAccess(workspace.allows(person, operation, target))
    if (workspace.policies(operation, target).length) throw new Refusal('blocked')
  }
  const definition = workspace.get(target, datasetDefinition)
  requireAccess(definition !== undefined && 'editable' in definition)
  const { columns, hiddenChannels } = workspace.dataLimits(person, target)
  requireAccess(!columns.length && !hiddenChannels.length)
  return { target, definition }
}

function current(call: Call, base: string) {
  if (call.workspace.revision !== base) throw new Refusal('stale')
}

const describe = operation({
  name: 'record.describe',
  description:
    'Read the editable dataset columns and current workspace revision. Requires record.get.',
  input: object({ dataset: name }),
  output: object({ definition: editable, revision }),
  effect: 'read',
  delegation: 'operation',
  authorize: (call, { dataset }) => access(call, dataset, 'record.describe'),
  execute: ({ workspace }, _, { definition }) => ({ definition, revision: workspace.revision }),
})

const get = operation({
  name: 'record.get',
  description:
    'Read one current editable record, who saved it, and the version that last changed each column.',
  input: object(ref),
  output: object({ revision, current: saved }),
  effect: 'read',
  delegation: 'operation',
  authorize: (call, { dataset }) => access(call, dataset, 'record.get'),
  execute: async ({ tx, workspace }, { dataset, record }) => ({
    revision: workspace.revision,
    current: await latest(tx, dataset, record),
  }),
})

const find = operation({
  name: 'record.search',
  description:
    'List current records by ID with optional exact field matches. Use the last record ID as after.',
  input: object({
    dataset: name,
    match: Type.Optional(submitted),
    after: Type.Optional(uuid),
    limit,
  }),
  output: object({ revision, records: Type.Array(saved) }),
  effect: 'read',
  delegation: 'operation',
  authorize: (call, { dataset }) => access(call, dataset, 'record.search'),
  async execute({ tx, workspace }, { dataset, match = {}, after, limit }, { definition }) {
    for (const [key, value] of Object.entries(match)) {
      const column = Object.hasOwn(definition.columns, key) ? definition.columns[key] : undefined
      if (!column || !accepts(column, value)) throw new Refusal('invalid_input')
    }
    return {
      revision: workspace.revision,
      records: await search(tx, dataset, after, match, limit ?? 10),
    }
  },
})

const history = operation({
  name: 'record.history',
  description: 'Read the versions of one record newest first. Use the last version as before.',
  input: object({
    ...ref,
    before: Type.Optional(Type.Integer({ minimum: 1, maximum: 2147483647 })),
    limit,
  }),
  output: Type.Array(historical),
  effect: 'read',
  delegation: 'operation',
  authorize: (call, { dataset }) => access(call, dataset, 'record.history'),
  execute: ({ tx }, { dataset, record, before, limit }) =>
    versions(tx, dataset, record, before, limit ?? 10),
})

const create = operation({
  name: 'record.create',
  description:
    'Create an editable record with a generated key. Omit decision columns. Use the current workspace revision.',
  input: object({ ...write, fields: submitted }),
  output: receipt,
  effect: 'write',
  delegation: 'operation',
  authorize: (call, { dataset }) => access(call, dataset, 'record.create'),
  async execute(call, { dataset, revision, fields }, { definition }) {
    current(call, revision)
    const record = randomUUID()
    const row = newRecord(definition, { id: record, fields, by: 'agent' })
    await lockRecords(call.tx, definition, true)
    await append(call, dataset, record, row, false)
    return { record, version: row.version, merged: false, reset: [] }
  },
})

async function updateOne(call: Call, definition: Editable, input: Static<typeof edit>) {
  const { record, fields, base } = input
  const previous = await latest(call.tx, definition.name, record)
  const next = changeRecord(definition, stateOf(previous), { by: 'agent', base, fields })
  if (next.record.version !== previous.version)
    await append(call, definition.name, record, next.record, false)
  return { record, version: next.record.version, merged: next.merged, reset: next.reset }
}

const update = operation({
  name: 'record.update',
  description:
    'Update 1 to 20 records atomically from their base versions. Never set a decision. Any changed record loses prior marks. On stale read each record again.',
  input: object({ ...write, edits: Type.Array(edit, { minItems: 1, maxItems: 20 }) }),
  output: object({ saved: Type.Array(receipt) }),
  effect: 'write',
  delegation: 'operation',
  authorize: (call, { dataset }) => access(call, dataset, 'record.update'),
  async execute(call, { revision, edits }, { definition }) {
    current(call, revision)
    if (new Set(edits.map((e) => e.record)).size !== edits.length)
      throw new Refusal('invalid_input')
    await lockRecords(call.tx, definition)
    const saved = []
    for (const edit of edits) saved.push(await updateOne(call, definition, edit))
    return { saved }
  },
})

const restore = operation({
  name: 'record.restore',
  description:
    'Restore ordinary fields from an earlier version of this record. Requires the exact current base. Saves a new version and clears marks. A prior decision is never restored.',
  input: object({ ...ref, revision, base: version, from: version }),
  output: object({ ...receipt.properties, restored_from: version }),
  effect: 'write',
  delegation: 'operation',
  authorize(call, { dataset }) {
    const result = access(call, dataset, 'record.restore')
    for (const op of ['record.history', 'record.update']) {
      requireAccess(!call.agent || mayCall(call.agent, op))
      access(call, dataset, op)
    }
    return result
  },
  async execute(call, { dataset, record, revision, base, from }, { definition }) {
    current(call, revision)
    await lockRecords(call.tx, definition)
    const now = await latest(call.tx, dataset, record)
    if (now.version !== base) throw new Refusal('stale')
    if (from >= base) throw new Refusal('invalid_input')
    const [source] = await versions(call.tx, dataset, record, from + 1, 1)
    if (source?.version !== from) throw new Refusal('invalid_input')
    const next = restoreRecord(definition, stateOf(now), stateOf(source))
    await append(call, dataset, record, next.record, false, from)
    return {
      record,
      version: next.record.version,
      merged: false,
      reset: next.reset,
      restored_from: from,
    }
  },
})

const decide = operation({
  name: 'record.decide',
  description:
    'Review an entire record and set a protected choice with fresh proof. A decision can never merge.',
  input: object({ ...write, ...edit.properties }),
  output: receipt,
  effect: 'write',
  async authorize(call, { dataset, record, fields, base }) {
    const { target, definition } = access(call, dataset, 'record.decide')
    if (
      !Object.keys(fields).some((key) => {
        const column = definition.columns[key]
        return column && 'needs_person' in column && column.needs_person
      })
    )
      throw new Refusal('invalid_input')
    // A refused duplicate says that another record exists, so its reader must be able to find it.
    if (definition.unique_when) access(call, dataset, 'record.search')
    await lockRecords(call.tx, definition)
    const row = await latest(call.tx, dataset, record)
    const next =
      row.version === base
        ? changeRecord(definition, stateOf(row), { fields, base, by: 'person' })
        : null
    // Report a conflict only for a new decision. A repeat still gets its receipt.
    const conflict = next !== null && (await taken(call.tx, definition, record, next.record))
    return { target, row, next, conflict }
  },
  decision(call, { dataset, record, revision, base }, { row, next, conflict }) {
    current(call, revision)
    if (!next) throw new Refusal('stale')
    if (conflict) throw new Refusal('not_unique')
    return {
      dataset,
      record,
      revision,
      base,
      before: row.values,
      after: next.record.values,
      reset: next.reset,
    }
  },
  async execute(call, { record, dataset, base }, { next, conflict }) {
    if (!next) throw new Refusal('stale')
    if (conflict) throw new Refusal('not_unique')
    if (next.record.version !== base) await append(call, dataset, record, next.record, true)
    return { record, version: next.record.version, merged: false, reset: next.reset }
  },
})
export const records = [describe, get, find, history, create, update, restore, decide]
