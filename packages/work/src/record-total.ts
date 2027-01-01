import { warehouseConnector } from '@dipper/connectors'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  mayCall,
  name,
  object,
  one,
  operation,
  outsideRead,
  Refusal,
  requireAccess,
  rows,
  toolResultBytes,
  Type,
  uuid,
  type Call,
  type Static,
  type Subject,
  type Tx,
  type Workspace,
} from '@dipper/kernel'
import type { Probes } from './connection.ts'
import { connection } from './definition.ts'
import { version as revision } from './patch.ts'
import { actsOn, markOf } from './record-contract.ts'
import { version } from './record-edit.ts'
import { accessRecord } from './records.ts'

function allow(workspace: Workspace, actor: Subject, op: string, target: string) {
  requireAccess(workspace.allows(actor, op, target))
  if (workspace.policies(op, target).length) throw new Refusal('blocked')
}

const projection = object({ ...actsOn.properties, measure: name })
type Projection = Static<typeof projection>
const member = object({ record: uuid, version, revision, matched: Type.Boolean() })
const row = object({
  ...member.properties,
  amount: Type.Integer({ minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }),
})
const records = Type.Array(row, { minItems: 1, maxItems: 1000 })
const identity = { snapshot: uuid, generation: version, observed_at: Type.String() }
const base = { ...projection.properties, ...identity, revision }

// Also checks the untrusted message from the warehouse driver process.
// Only an individual source reference may go back with the total.
export const recordCopy = object({
  ...identity,
  publication: uuid,
  rows: Type.Integer({ minimum: 1, maximum: 1000 }),
  count: Type.Integer({ minimum: 0, maximum: 1000 }),
  sum: Type.Union([Type.String({ pattern: '^(0|-?[1-9][0-9]{0,18})$' }), Type.Null()]),
  lineage: records,
})
export type RecordCopy = Static<typeof recordCopy>

function selection(call: Call, input: Projection, operation: string) {
  const { target, definition } = accessRecord(call, input.dataset, operation)
  for (const needed of ['record.search', 'record.history']) {
    requireAccess(!call.agent || mayCall(call.agent, needed))
    accessRecord(call, input.dataset, needed)
  }
  const mark = markOf(definition, input.where)
  if (
    !mark ||
    !Object.hasOwn(definition.columns, input.measure) ||
    definition.columns[input.measure]?.type !== 'integer'
  )
    throw new Refusal('invalid_input')
  return { target, args: [input.dataset, input.measure, ...mark] }
}

// Both queries project exactly these fields. Values and column names
// are bound. An ordinary save can never count as a reviewed record.
const fields = `v.record,v.version,v.revision,v.fields->$2::text as amount,
 (v.decided and v.fields->>$3::text=$4) as matched`

// Fixed-size evidence even for repeated reads of 1,000 records. Bind
// identities only. Amounts and marks are checked from the original rows.
function manifest(records: Static<typeof row>[]) {
  const references = JSON.stringify(records.map(({ record, version }) => ({ record, version })))
  return { references, fingerprint: createHash('sha256').update(references).digest('hex') }
}

export const snapshot = operation({
  name: 'record.snapshot',
  description:
    'Read one integer and whether a protected mark matches, across all records in one snapshot. Includes each source version. No data sent outside Dipper.',
  input: projection,
  output: object({ ...base, records }),
  effect: 'read',
  delegation: 'operation',
  authorize: (call, input) => selection(call, input, 'record.snapshot'),
  async execute({ tx, trace, workspace, agent }, input, { args }) {
    // One statement, not a walk through search pages that could come
    // from different commits. No deletes: each save adds one version.
    const [result] = await rows(
      tx,
      object({ observed_at: Type.String(), records }),
      `
      select to_char(statement_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as observed_at,
        jsonb_agg(s order by record) as records
      from (select distinct on (v.record) ${fields}
        from record_version v where v.dataset=$1 order by v.record,v.version desc) s
      having count(*)>0`,
      args,
    )
    if (!result) throw new Refusal('no_records')
    const generation = result.records.reduce((n, row) => n + row.version, 0)
    const answer = {
      ...input,
      ...result,
      snapshot: trace,
      revision: workspace.revision,
      generation,
    }
    if (
      agent?.grant === null &&
      Buffer.byteLength(JSON.stringify({ ok: true, trace, result: answer })) > toolResultBytes
    )
      throw new Refusal('snapshot_too_large')
    await tx.query(
      `insert into record_snapshot(dataset,measure,mark,choice,trace,observed_at,generation,versions)
      values($1,$2,$3,$4,$5,$6,$7,$8)`,
      [...args, trace, result.observed_at, generation, manifest(result.records).fingerprint],
    )
    return answer
  },
})

async function liveGeneration(tx: Tx, dataset: string) {
  const { generation } = await one(
    tx,
    object({ generation: Type.String() }),
    `
    select coalesce(sum(last.version),0)::text as generation
      from (select distinct on (record) version from record_version
            where dataset=$1 order by record,version desc) last`,
    [dataset],
  )
  return Number(generation)
}

// A warehouse is not an authority on what a workspace allowed or which
// records it returned. Replay the original version list locally and check
// every row, even when the total is unchanged.
async function verify(tx: Tx, args: string[], copy: RecordCopy) {
  const { references, fingerprint } = manifest(copy.lineage)
  const expected = await rows(
    tx,
    row,
    `
    select ${fields} from record_snapshot s
      cross join jsonb_to_recordset($9::jsonb) source(record uuid,version int)
      join record_version v on v.dataset=s.dataset and v.record=source.record and v.version=source.version
      where s.dataset=$1 and s.measure=$2 and s.mark=$3 and s.choice=$4
        and s.trace=$5 and s.observed_at=$6 and s.generation=$7 and s.versions=$8
      order by v.record`,
    [...args, copy.snapshot, copy.observed_at, copy.generation, fingerprint, references],
  )
  if (!expected.length || !isDeepStrictEqual(expected, copy.lineage))
    throw new Refusal('unavailable')
}

const ref = object({ connection: name, record: Type.Optional(uuid) })
type Request = Static<typeof ref> & Projection
const shared = {
  ...base,
  publication: uuid,
  connection: name,
  live_generation: version,
  status: Type.Union([Type.Literal('current'), Type.Literal('behind')]),
  rows: Type.Integer(),
  count: Type.Integer(),
  sum: Type.Union([Type.String(), Type.Null()]),
  source: Type.Union([member, Type.Null()]),
}

async function planTotal(probes: Probes, call: Call, input: Request) {
  const { target, args } = selection(call, input, 'record.total')
  const { workspace, person, trace } = call
  const link = 'connection/' + input.connection
  allow(workspace, person, 'connection.test', link)
  const binding = workspace.get(link, connection)
  requireAccess(binding?.connector === warehouseConnector.connector)
  const reader = probes.get(warehouseConnector.connector + '/' + binding.account)?.records
  if (!reader || reader.dataset !== input.dataset) throw new Refusal('blocked')
  const live = await liveGeneration(call.tx, input.dataset)
  if (!live) throw new Refusal('no_records')
  // Keep the rows private to this plan until local verification at disclosure.
  let copy: RecordCopy | undefined
  return {
    target,
    readStamp: String(live),
    async answer() {
      copy = await reader.read(trace)
      if (copy.generation > live) throw new Refusal('unavailable')
      const { lineage, ...summary } = copy
      const { dataset, measure, where, connection, record } = input
      const row = record ? lineage.find((r) => r.record === record) : undefined
      return {
        dataset,
        measure,
        where,
        connection,
        ...summary,
        revision: workspace.revision,
        live_generation: live,
        status: summary.generation === live ? ('current' as const) : ('behind' as const),
        source: row
          ? {
              record: row.record,
              version: row.version,
              revision: row.revision,
              matched: row.matched,
            }
          : null,
      }
    },
    async confirm(tx: Tx) {
      if (!copy) throw new Refusal('unavailable')
      await verify(tx, args, copy)
      await tx.query(
        'insert into record_total_evidence(trace,snapshot,publication,live_generation) values($1,$2,$3,$4)',
        [trace, copy.snapshot, copy.publication, live],
      )
    },
  }
}

export function recordTotal(probes: Probes) {
  return outsideRead({
    name: 'record.total',
    description:
      'Total an integer for a protected mark in the published test copy. Check status against live saves. Supply a record ID to trace one source version.',
    input: object({ ...projection.properties, ...ref.properties }),
    output: object({ ...shared, governed: Type.Literal(false) }),
    delegation: 'operation',
    authorize: (call, input) => planTotal(probes, call, input),
    read: async (plan) => ({ ...(await plan.answer()), governed: false as const }),
    disclosed: ({ tx }, _, plan) => plan.confirm(tx),
  })
}
