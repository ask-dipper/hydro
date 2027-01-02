import { createHash } from 'node:crypto'
import { matches, object, Type, uuid } from '@dipper/kernel'
import type { Intent } from './store.ts'

export type Answer =
  | { state: 'happened'; id: string; snapshot?: Record<string, unknown>; charged?: number }
  | { state: 'did_not_happen' }
  | { state: 'unknown' }
export type ActionLookupResult = {
  found: boolean
  order_id: string
  tags?: string[]
  tag_present?: boolean
  total_refunded?: string | null
  refund_count?: number
  matched_refund_id?: string | null
  updated_at: string | null
}
export type PreflightResult = {
  provider_ids: string[]
  eligibility?: {
    eligible: boolean
    reason?: string
    maximum_amount_cents?: number
  }
}
export type UndoResult =
  | { state: 'happened'; id: string }
  | { state: 'drifted'; expected: string[]; actual: string[]; reason: string }
  | { state: 'did_not_happen' }
  | { state: 'unknown' }

export const timeoutMs = 3000
const accepted = object({
  id: uuid,
  charged: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
})
const refused = object({ refused: Type.Literal(true) })

// The installer, not the function definition, binds accounts to a specific
// receiver or provider host. Credentials can rotate without changing the outside account.
export type TestAccount = {
  connector?: 'test'
  origin: string
  token: string
  rememberedSeconds: number | null
}
export type ConnectorAccount = {
  connector: 'shopify'
  origin: string
  token?: string
  rememberedSeconds: null
  send(intent: Intent, key: string, attempt: number): Promise<Answer>
  lookup(intent: Intent, key: string): Promise<ActionLookupResult>
  undo(intent: Intent, snapshot: Record<string, unknown>): Promise<UndoResult>
  preflight?(intent: Intent, key: string): Promise<PreflightResult>
}
export type Account = TestAccount | ConnectorAccount
export type Accounts = ReadonlyMap<string, Account>

export function fingerprint(origin: string) {
  return createHash('sha256').update(origin).digest('hex')
}

export function overlapKey(intent: Intent, fields: string[]) {
  const values = [...fields].sort().map((key) => [key, intent.input[key]])
  return fingerprint(JSON.stringify([intent.account, intent.action, values]))
}

export function retention(workspace: number | null, receiver: number | null) {
  return workspace === null || receiver === null ? null : Math.min(workspace, receiver)
}

export async function smallReply(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) return null
  const bytes: Uint8Array[] = []
  let length = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.byteLength
    if (length > 4096) {
      await reader.cancel()
      return null
    }
    bytes.push(value)
  }
  const result: unknown = JSON.parse(Buffer.concat(bytes).toString('utf8'))
  return result
}

// A success is positive evidence. A refusal can settle a first send only; it says
// nothing about a previous attempt whose answer was lost.
export async function send(
  accounts: Accounts,
  intent: Intent,
  endpoint: string,
  key: string,
  attempt: number,
): Promise<Answer> {
  const account = accounts.get(intent.account)
  if (!account || fingerprint(account.origin) !== endpoint) throw new Error('Account unavailable')
  if ('send' in account) return account.send(intent, key, attempt)
  const action = /^test\.([a-z][a-z0-9_]{0,62})$/.exec(intent.action)?.[1]
  if (!action) throw new Error('Not a declared action')
  try {
    const response = await fetch(account.origin + '/actions/' + action, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + account.token,
        'Idempotency-Key': key,
      },
      body: JSON.stringify(intent.input),
    })
    if (response.status !== 200 && response.status !== 422) {
      await response.body?.cancel()
      return { state: 'unknown' }
    }
    const answer = await smallReply(response)
    if (response.status === 200 && matches(accepted, answer))
      return {
        state: 'happened',
        id: answer.id,
        ...(answer.charged !== undefined && { charged: answer.charged }),
      }
    if (attempt === 1 && response.status === 422 && matches(refused, answer))
      return { state: 'did_not_happen' }
  } catch (error) {
    // Only a refusal during connect establishes that the first attempt never
    // reached the receiver. Resets, timeouts and refusals on retries do not.
    const cause = error instanceof Error ? error.cause : null
    if (
      attempt === 1 &&
      cause instanceof Error &&
      'code' in cause &&
      cause.code === 'ECONNREFUSED' &&
      'syscall' in cause &&
      cause.syscall === 'connect'
    )
      return { state: 'did_not_happen' }
  }
  return { state: 'unknown' }
}

export function lookupAction(
  accounts: Accounts,
  intent: Intent,
  endpoint: string,
  key: string,
): Promise<ActionLookupResult> {
  const account = accounts.get(intent.account)
  if (!account || fingerprint(account.origin) !== endpoint || !('lookup' in account))
    throw new Error('Lookup unavailable')
  return account.lookup(intent, key)
}

export function undoAction(
  accounts: Accounts,
  intent: Intent,
  endpoint: string,
  snapshot: Record<string, unknown>,
): Promise<UndoResult> {
  const account = accounts.get(intent.account)
  if (!account || fingerprint(account.origin) !== endpoint || !('undo' in account))
    throw new Error('Undo unavailable')
  return account.undo(intent, snapshot)
}

export function canPreflight(accounts: Accounts, intent: Intent, endpoint: string): boolean {
  const account = accounts.get(intent.account)
  return Boolean(
    account &&
    fingerprint(account.origin) === endpoint &&
    'preflight' in account &&
    account.preflight,
  )
}

export function preflightAction(
  accounts: Accounts,
  intent: Intent,
  endpoint: string,
  key: string,
): Promise<PreflightResult> {
  const account = accounts.get(intent.account)
  if (
    !account ||
    fingerprint(account.origin) !== endpoint ||
    !('preflight' in account) ||
    !account.preflight
  )
    throw new Error('Preflight unavailable')
  return account.preflight(intent, key)
}
