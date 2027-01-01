import { rows, type Tx } from './db.ts'
import { Refusal } from './error.ts'
import { object, Type, uuid } from './schema.ts'

const previous = object({
  trace: uuid,
  run: Type.Union([uuid, Type.Null()]),
  matches: Type.Boolean(),
  result: Type.Unknown(),
})

// Serialize a caller's short local transactions, never an outside send. Hash collisions
// in the advisory lock only add contention: exact receipt identity is checked separately.
export async function receipt(
  tx: Tx,
  actor: string,
  operation: string,
  key: string,
  input: unknown,
) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(key)) throw new Refusal('invalid_input')
  const values = [actor, operation, key, JSON.stringify(input)]
  await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 1))', [
    JSON.stringify([actor, operation, key]),
  ])
  const [prior] = await rows(
    tx,
    previous,
    `select trace,run,result,request_digest=sha256(convert_to($4::jsonb::text,'UTF8')) as matches
     from receipt where actor=$1 and operation=$2 and request_key=sha256(convert_to($3,'UTF8'))`,
    values,
  )
  if (prior && !prior.matches) throw new Refusal('conflict')
  return {
    prior,
    async save(trace: string, run: string | null, result: unknown) {
      await tx.query(
        `insert into receipt(actor,operation,request_key,request_digest,trace,run,result)
       values ($1,$2,sha256(convert_to($3,'UTF8')),sha256(convert_to($4::jsonb::text,'UTF8')),$5,$6,$7)`,
        [...values, trace, run, JSON.stringify(result)],
      )
    },
  }
}
