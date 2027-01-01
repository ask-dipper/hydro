import { randomUUID } from 'node:crypto'
import type { Tx } from './db.ts'
import { Refusal } from './error.ts'

export type Proof = { nonce: string; verified: boolean }
export type Challenge = { nonce: string; summary: unknown }

// The server supplies a password check, never a caller's claim to be present. The
// digest includes the exact consequences we showed, not just a request identifier.
export async function presence(
  tx: Tx,
  sessionId: string,
  binding: unknown,
  summary: unknown,
  proof: Proof | undefined,
): Promise<Challenge | null> {
  const subject = JSON.stringify([binding, summary])
  if (proof) {
    if (!proof.verified) throw new Refusal('presence_failed')
    const consumed = await tx.query(
      `delete from challenge where id=$1 and session_id=$2
       and binding=sha256(convert_to($3::jsonb::text,'UTF8')) and expires_at>clock_timestamp()`,
      [proof.nonce, sessionId, subject],
    )
    if (consumed.rowCount !== 1) throw new Refusal('presence_failed')
    return null
  }
  await tx.query('delete from challenge where expires_at<=clock_timestamp()')
  const nonce = randomUUID()
  await tx.query(
    `insert into challenge(id,session_id,binding,expires_at)
     values ($1,$2,sha256(convert_to($3::jsonb::text,'UTF8')),clock_timestamp()+interval '90 seconds')`,
    [nonce, sessionId, subject],
  )
  return { nonce, summary }
}
