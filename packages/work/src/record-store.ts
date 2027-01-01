import {
  attribution,
  name,
  object,
  Refusal,
  requireAccess,
  rows,
  Type,
  uuid,
  type Call,
  type Snapshot,
  type Tx,
} from '@dipper/kernel'
import type { Editable, Fields } from './editable.ts'
import { state, version, type RecordState } from './record-edit.ts'

// The first save freezes the columns, therefore the generated grain, and any unique_when.
// Check at proposal and under the activation lock, not just at draft time.
export async function checkRecordShapes(tx: Tx, snapshot: Snapshot) {
  const definitions = snapshot.definitions.filter((d) => d.kind === 'dataset' && 'editable' in d)
  const conflict = await tx.query(
    `select 1 from record_scope s where not exists(
    select 1 from jsonb_array_elements($1::jsonb) d
    where d->>'name'=s.dataset and d->'columns'=s.columns
      and d->'unique_when' is not distinct from s.unique_when
  ) limit 1`,
    [JSON.stringify(definitions)],
  )
  if (conflict.rowCount) throw new Refusal('blocked')
}

export const saved = object({
  record: uuid,
  ...state.properties,
  changed_by: Type.String(),
  represented: Type.Union([Type.String(), Type.Null()]),
  grant_id: Type.Union([uuid, Type.Null()]),
  revision: Type.String(),
  trace: uuid,
  decided: Type.Boolean(),
  at: Type.String(),
})
const projection = `record, version, fields as values, changed, actor as changed_by,
  represented, grant_id, revision, trace, decided, at::text as at from record_version`
const select = 'select ' + projection

export async function latest(tx: Tx, dataset: string, id: string) {
  const [current] = await rows(
    tx,
    saved,
    select + ' where dataset=$1 and record=$2 order by version desc limit 1',
    [dataset, id],
  )
  requireAccess(current !== undefined)
  return current
}

export const historical = object({ ...saved.properties, restored_from: Type.Optional(version) })
const entry = object({ ...saved.properties, restored_from: Type.Union([version, Type.Null()]) })
export async function versions(
  tx: Tx,
  dataset: string,
  id: string,
  before: number | undefined,
  limit: number,
) {
  const list = await rows(
    tx,
    entry,
    'select restored_from,' +
      projection +
      ` where dataset=$1 and record=$2 and ($3::int is null or version<$3)
    order by version desc limit $4`,
    [dataset, id, before ?? null, limit],
  )
  return list.map(({ restored_from, ...save }) =>
    restored_from === null ? save : { ...save, restored_from },
  )
}

export function search(
  tx: Tx,
  dataset: string,
  after: string | undefined,
  match: Fields,
  limit: number,
) {
  // Filter after picking the newest version. Old matches must never bring
  // either a previous value or a now-nonmatching record back into the answer.
  return rows(
    tx,
    saved,
    `select * from (
   select distinct on (record) ${projection}
   where dataset=$1 and ($2::uuid is null or record>$2)
   order by record,version desc
 ) current_records where current_records.values @> $3::jsonb order by record limit $4`,
    [dataset, after ?? null, JSON.stringify(match), limit],
  )
}

// All writers take this lock before reading a base, even for a single row.
// The workspace has already been locked for reading by the operation registry.
export async function lockRecords(tx: Tx, definition: Editable, creating = false) {
  const { name, columns, unique_when: rule } = definition
  const args = [name, JSON.stringify(columns), rule ? JSON.stringify(rule) : null]
  if (creating)
    await tx.query(
      'insert into record_scope(dataset,columns,unique_when) values($1,$2,$3) on conflict do nothing',
      args,
    )
  const match = await tx.query(
    `select 1 from record_scope where dataset=$1 and columns=$2::jsonb
      and unique_when is not distinct from $3::jsonb for no key update`,
    args,
  )
  requireAccess(match.rowCount === 1)
}

/**
 * Whether another current record already holds this one's place under `unique_when`.
 * Only a decision can set a mark, so only a decision asks. Hold `lockRecords` through
 * commit, or a competing mark could be saved after this answer.
 */
export async function taken(
  tx: Tx,
  { name, unique_when: rule }: Editable,
  record: string,
  { values }: RecordState,
) {
  if (!rule || Object.entries(rule.where).some(([key, value]) => values[key] !== value))
    return false
  const keys = [...rule.columns, ...Object.keys(rule.where)]
  const match = Object.fromEntries(Object.entries(values).filter(([key]) => keys.includes(key)))
  // At most one record holds a place, so a second result is always another record.
  const holders = await search(tx, name, undefined, match, 2)
  return holders.some((holder) => holder.record !== record)
}

export const receipt = object({
  record: uuid,
  version: Type.Integer(),
  merged: Type.Boolean(),
  reset: Type.Array(name),
})
export async function append(
  call: Call,
  dataset: string,
  record: string,
  next: RecordState,
  decided: boolean,
  restoredFrom?: number,
) {
  const { tx, workspace, agent, person, trace } = call
  const fields = JSON.stringify(next.values)
  // Leave room for the version map and attribution in a 16 KiB tool result.
  if (Buffer.byteLength(fields) > 12 * 1024) throw new Refusal('record_limit')
  const quota = await tx.query(
    `with period as (select (statement_timestamp() at time zone 'UTC')::date as today)
 update record_scope set entries=entries+$2,day=today,writes=case when day=today then writes+1 else 1 end
 from period where dataset=$1 and entries+$2<=1000 and (day<today or (day=today and writes<1000))`,
    [dataset, next.version === 1 ? 1 : 0],
  )
  if (quota.rowCount !== 1) throw new Refusal('record_limit')
  const { actor, represented, grant } = attribution(person, agent?.agent, agent?.grant)
  await tx.query(
    `insert into record_version(dataset,record,version,fields,changed,actor,represented,grant_id,revision,trace,decided,restored_from)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      dataset,
      record,
      next.version,
      fields,
      JSON.stringify(next.changed),
      actor,
      represented ?? null,
      grant ?? null,
      workspace.revision,
      trace,
      decided,
      restoredFrom ?? null,
    ],
  )
  // A held or approval-bound action must notice an edit without waiting
  // for a person's next attempt to answer. Reserve checks again under the
  // same dataset lock even if this wake is delayed.
  if (next.version > 1)
    await tx.query(
      `insert into outbox(run,kind)
    select r.id,'wake' from run r join action_record a on a.run=r.id
    where r.state='waiting' and a.state='ready' and
     a.intent->'row'->>'dataset'=$1 and a.intent->'row'->>'record'=$2`,
      [dataset, record],
    )
}

export function stateOf({ version, values, changed }: RecordState): RecordState {
  return { version, values, changed }
}
