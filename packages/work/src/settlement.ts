import { randomUUID } from 'node:crypto'
import {
  object,
  operation,
  outsideRead,
  Refusal,
  requireAccess,
  rows,
  Type,
  uuid,
  type Call,
} from '@dipper/kernel'
import { fingerprint, lookupAction, undoAction, type Accounts } from './connector.ts'
import { seesSource } from './record-source.ts'
import { lockScope, saveOutcome } from './advance.ts'
import { runRef } from './requests.ts'
import {
  actionState,
  findRun,
  intent,
  maybeOutsideId,
  maybeText,
  outsideId,
  type Run,
} from './store.ts'

export const evidence = Type.String({
  minLength: 8,
  maxLength: 160,
  pattern: '^[a-zA-Z0-9][a-zA-Z0-9._:/-]+$',
})
const disposition = object({
  responder: Type.String(),
  at: Type.String(),
  outcome: Type.Union([Type.Literal('happened'), Type.Literal('did_not_happen')]),
  evidence,
  trace: uuid,
})

export function maySettle(call: Call, { intent }: Run) {
  const { workspace, person } = call
  if (!seesSource(call, intent.row?.dataset)) return false
  const target = intent.connection
  return (
    workspace.allows(person, 'action.settle', target) &&
    workspace.policies('action.settle', target).length === 0
  )
}

async function inspect(call: Call, id: string, lock = false) {
  const record = await findRun(call.tx, id, lock)
  requireAccess(record !== undefined && maySettle(call, record))
  return { target: 'action_record/' + id, run: id, record }
}

const facts = (r: Run) => ({
  run: r.id,
  owner: r.owner,
  intent: r.intent,
  attempts: r.attempts,
  outside_key: r.key,
  outside_id: r.outside_id,
  action: r.action_state,
  reason: r.reason,
  cancel_requested: r.canceled,
  ...(r.recovery && r.last_known && { recovery: r.recovery, last_known: r.last_known }),
})

export const action = operation({
  name: 'action.show',
  effect: 'read',
  input: runRef,
  output: object({
    run: uuid,
    owner: Type.String(),
    intent,
    attempts: Type.Integer(),
    outside_key: uuid,
    outside_id: maybeOutsideId,
    action: actionState,
    reason: maybeText,
    cancel_requested: Type.Boolean(),
    recovery: Type.Optional(uuid),
    last_known: Type.Optional(actionState),
    settlement: Type.Union([disposition, Type.Null()]),
  }),
  // A concurrent settlement must not appear alongside the previous outcome.
  authorize: (call, { run }) => inspect(call, run, true),
  async execute({ tx }, { run }, { record }) {
    const [answer] = await rows(
      tx,
      disposition,
      `select responder,decided_at::text as at,outcome,evidence,trace
      from settlement where run=$1`,
      [run],
    )
    return { ...facts(record), settlement: answer ?? null }
  },
})

export const settle = operation({
  name: 'action.settle',
  effect: 'write',
  input: Type.Union([
    object({ run: uuid, outcome: Type.Literal('happened'), outside_id: outsideId, evidence }),
    object({ run: uuid, outcome: Type.Literal('did_not_happen'), evidence }),
  ]),
  output: runRef,
  authorize: (call, { run }) => inspect(call, run, true),
  decision(_call, input, { record }) {
    return { review: facts(record), finding: input }
  },
  async execute({ tx, person, trace }, input, { run, record }) {
    if (record.action_state !== 'unknown') throw new Refusal('stale')
    await lockScope(tx, record.scope)
    const { outcome, evidence } = input
    await tx.query(
      `insert into settlement(run,trace,responder,evidence,outcome,outside_id)
      values($1,$2,$3,$4,$5,$6)`,
      [
        run,
        trace,
        person,
        evidence,
        outcome,
        input.outcome === 'happened' ? input.outside_id : null,
      ],
    )
    const answer =
      input.outcome === 'happened'
        ? { state: input.outcome, id: input.outside_id }
        : { state: input.outcome }
    if (outcome === 'did_not_happen' && !record.recovery) {
      // A ready duplicate can still be waiting for input, approval, or
      // its first wake. It may never have seen the blocker. Serialize
      // admission with this snapshot, not with the receiver's reply.
      await tx.query('select pg_advisory_xact_lock(hashtextextended($1,4))', [record.scope])
      await tx.query(
        `insert into cleared_hold(held,blocker)
        select run,$1 from action_record where overlap_key=$2 and state='ready'`,
        [run, record.scope],
      )
    }
    await saveOutcome(tx, record, answer, 'settled')
    return { run }
  },
})

export function lookup(accounts: Accounts) {
  return outsideRead({
    name: 'action.lookup',
    description:
      'Query the outside provider for the current state of a declared action without changing it.',
    input: runRef,
    output: object({
      run: uuid,
      found: Type.Boolean(),
      order_id: Type.String(),
      tags: Type.Optional(Type.Array(Type.String())),
      tag_present: Type.Optional(Type.Boolean()),
      total_refunded: Type.Optional(maybeText),
      refund_count: Type.Optional(Type.Integer()),
      matched_refund_id: Type.Optional(maybeOutsideId),
      updated_at: maybeText,
    }),
    async authorize(call, { run }) {
      const { target, record } = await inspect(call, run, false)
      const account = accounts.get(record.intent.account)
      if (!account || fingerprint(account.origin) !== record.endpoint || !('lookup' in account))
        throw new Refusal('blocked')
      return { target, run, intent: record.intent, endpoint: record.endpoint, key: record.key }
    },
    async read({ run, intent, endpoint, key }) {
      const result = await lookupAction(accounts, intent, endpoint, key)
      return { run, ...result }
    },
  })
}

const undoDiff = object({
  expected: Type.Array(Type.String()),
  actual: Type.Array(Type.String()),
  reason: Type.String(),
})

export function undo(accounts: Accounts) {
  return operation({
    name: 'action.undo',
    description:
      'Reverse a completed reversible action if the outside state still matches what the action produced.',
    effect: 'write',
    input: runRef,
    output: object({
      id: uuid,
      original_run: uuid,
      undo_action: Type.String(),
      state: Type.Union([
        Type.Literal('happened'),
        Type.Literal('drifted'),
        Type.Literal('did_not_happen'),
        Type.Literal('unknown'),
      ]),
      outside_id: maybeOutsideId,
      diff: Type.Optional(undoDiff),
    }),
    async authorize(call, { run }) {
      const record = await findRun(call.tx, run, true)
      requireAccess(record !== undefined && seesSource(call, record.intent.row?.dataset))
      const undoName = record.undo_action
      if (!undoName) throw new Refusal('blocked')
      const target = record.intent.connection
      requireAccess(call.workspace.allows(call.person, undoName, target))
      if (call.workspace.policies(undoName, target).length > 0) throw new Refusal('blocked')
      const account = accounts.get(record.intent.account)
      if (!account || fingerprint(account.origin) !== record.endpoint || !('undo' in account))
        throw new Refusal('blocked')
      return { target: 'action_record/' + run, run, record, undoName }
    },
    decision(_call, _input, { record, undoName }) {
      return {
        original_run: record.id,
        undo_action: undoName,
        intent: record.intent,
        outside_id: record.outside_id,
      }
    },
    async execute({ tx, person, trace }, { run }, { record, undoName }) {
      if (record.action_state !== 'happened') throw new Refusal('stale')
      if (!record.undo_snapshot) throw new Refusal('blocked')
      const existing = await tx.query(
        "select 1 from action_undo where original_run=$1 and state='happened'",
        [run],
      )
      if (existing.rowCount) throw new Refusal('stale')
      await lockScope(tx, record.scope)
      const result = await undoAction(
        accounts,
        record.intent,
        record.endpoint,
        record.undo_snapshot,
      )
      const id = randomUUID()
      const diff =
        result.state === 'drifted'
          ? { expected: result.expected, actual: result.actual, reason: result.reason }
          : null
      const outId = result.state === 'happened' ? result.id : null
      await tx.query(
        `insert into action_undo(id,original_run,trace,responder,undo_action,state,outside_id,diff)
        values($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, run, trace, person, undoName, result.state, outId, diff],
      )
      return {
        id,
        original_run: run,
        undo_action: undoName,
        state: result.state,
        outside_id: outId,
        ...(diff && { diff }),
      }
    },
  })
}
