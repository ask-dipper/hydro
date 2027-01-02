import {
  guidance,
  object,
  operation,
  Refusal,
  requireAccess,
  rows,
  Type,
  uuid,
  type Call,
} from '@dipper/kernel'
import {
  decisionRow,
  decisionsSQL,
  earlier,
  findRun,
  intent,
  maybeText,
  now,
  wake,
  type Decision,
  type Run,
} from './store.ts'
import { findWork, type Build } from './build.ts'
import { requestsApproval } from './gates.ts'
import { accept, always, offer } from './allowance.ts'
import { guidanceFor } from './guidance.ts'
import { priorEffects, runRef } from './requests.ts'
import { maySettle } from './settlement.ts'
import { currentMark, seesSource } from './record-source.ts'
import type { Resources } from './action-authority.ts'
import { inputInbox, inputItem } from './input.ts'
import { publicationInbox, publicationItem } from './changes.ts'

const review = object({
  request: object({ kind: Type.Literal('settlement'), run: uuid, state: Type.Literal('unknown') }),
  owner: Type.String(),
  intent,
  attempts: Type.Integer(),
  cancel_requested: Type.Boolean(),
})
const item = object({
  context: Type.Optional(guidance),
  request: decisionRow,
  owner: Type.String(),
  agent: Type.Optional(maybeText),
  intent,
  earlier: Type.Array(earlier),
  withheld: Type.Optional(Type.Integer()),
  settled_absent: Type.Array(uuid),
})
async function details(call: Call, request: Decision, run: Run | Build) {
  return {
    request,
    ...guidanceFor(call, run.intent, run.agent),
    owner: run.owner,
    ...(run.agent && { agent: run.agent }),
    intent: run.intent,
    ...(await priorEffects(call, run, request.prior, true)),
  }
}

// Routing alone is not a grant. The current policy must still ask this group.
async function eligible(call: Call, decision: Decision, run: Run | Build) {
  const { tx, workspace, person } = call
  if (run.authority_lost || !seesSource(call, run.intent.row?.dataset)) return false
  // Revocation may have committed while the durable wake is still queued.
  if (run.agent_grant) {
    const active = await tx.query(
      'select 1 from agent_grant where id=$1 and revoked_at is null and expires_at>clock_timestamp() for share',
      [run.agent_grant],
    )
    if (!active.rowCount) return false
  }
  if (decision.kind === 'confirmation')
    return (
      run.owner === person &&
      decision.recipient === 'person/' + person &&
      workspace.allows(person, 'run.start', 'function/' + run.intent.function) &&
      workspace.allows(person, run.intent.action, run.intent.connection, {
        canUndo: 'undo_action' in run && run.undo_action !== null,
      }) &&
      (!('plan' in run) || workspace.allows(person, 'dataset.build', 'dataset/' + run.plan.dataset))
    )
  if (
    run.owner === person ||
    ('started_by' in run && run.started_by === person) ||
    ('information' in run && run.information?.responder === person) ||
    !workspace.inGroup(person, decision.recipient)
  )
    return false
  return requestsApproval(
    workspace,
    decision.recipient,
    run.intent,
    'plan' in run ? run.plan.dataset : null,
  )
}

export const inbox = (resources: Resources) =>
  operation({
    name: 'inbox.list',
    effect: 'read',
    input: object({
      section: Type.Optional(
        Type.Union([
          Type.Literal('settlements'),
          Type.Literal('decisions'),
          Type.Literal('publications'),
          Type.Literal('inputs'),
        ]),
      ),
      offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 2147483647 })),
    }),
    output: Type.Array(Type.Union([review, publicationItem, item, inputItem])),
    authorize: ({ person }) => ({ target: 'person/' + person }),
    async execute(call, { section, offset }) {
      const { person, workspace, tx } = call
      const items = []
      if (offset && !section) throw new Refusal('invalid_input')
      let skip = offset ?? 0
      if (!section || section === 'settlements') {
        const unknown = await rows(
          tx,
          runRef,
          `select a.run from action_record a left join recovery_action c on c.run=a.run
          where a.state='unknown' or (c.run is not null and a.state in ('ready','sending')) order by first_sent_at,a.run`,
        )
        for (const { run: id } of unknown) {
          const run = await findRun(tx, id)
          if (run?.action_state !== 'unknown' || !maySettle(call, run)) continue
          if (skip > 0) {
            skip--
            continue
          }
          items.push({
            request: { kind: 'settlement' as const, run: id, state: 'unknown' as const },
            owner: run.owner,
            intent: run.intent,
            attempts: run.attempts,
            cancel_requested: run.canceled,
          })
          if (items.length === 100) return items
        }
      }
      // One contributor's drafts cannot bury the approval needed by a live run.
      if (!section || section === 'decisions') {
        const decisions = await rows(
          tx,
          decisionRow,
          decisionsSQL +
            " where recipient=any($1) and state='pending' and expires_at>clock_timestamp() order by created_at,id",
          [['person/' + person, ...workspace.groups(person)]],
        )
        for (const decision of decisions) {
          const run = await findWork(tx, decision.run)
          if (!run || run.canceled || run.access_ended || !(await eligible(call, decision, run)))
            continue
          if (run.intent.row && !(await currentMark(call, run.intent.row, false))) continue
          if (skip > 0) {
            skip--
            continue
          }
          items.push(await details(call, decision, run))
          if (items.length === 100) return items
        }
      }
      if (!section || section === 'inputs') {
        items.push(...(await inputInbox(call, 100 - items.length, skip, resources)))
        if (items.length === 100) return items
      }
      if (!section || section === 'publications')
        items.push(...(await publicationInbox(call, 100 - items.length, skip)))
      return items
    },
  })

const answer = object({
  id: uuid,
  choice: Type.Union([Type.Literal('approve'), Type.Literal('reject')]),
  always: Type.Optional(always),
})
export function decide(kind: Decision['kind']) {
  return operation({
    name: kind + '.decide',
    // Both choices use one schema. Authorize for the strongest consequence:
    // approving the last decision can release an outside send immediately.
    effect: 'external',
    input: answer,
    output: runRef,
    async authorize(call, { id, choice, always }) {
      if (always && (kind !== 'confirmation' || choice !== 'approve'))
        throw new Refusal('invalid_input')
      const { tx } = call
      const [request] = await rows(tx, decisionRow, decisionsSQL + ' where id=$1', [id])
      requireAccess(request !== undefined && request.kind === kind)
      const run = await findWork(tx, request.run, true)
      requireAccess(run !== undefined && (await eligible(call, request, run)))
      if (always && 'plan' in run) throw new Refusal('invalid_input')
      return {
        target: kind + '/' + id,
        run: run.id,
        details: await details(call, request, run),
        ended: run.access_ended !== null,
        current: !run.intent.row || (await currentMark(call, run.intent.row, true)),
        canceled: run.canceled,
        endpoint: 'endpoint' in run ? run.endpoint : '',
        scope: always && 'endpoint' in run ? await offer(call, run, always) : null,
      }
    },
    decision(_call, { choice }, plan) {
      if (plan.ended || !plan.current) throw new Refusal('stale')
      return { choice, ...plan.details, ...(plan.scope && { always: plan.scope }) }
    },
    async execute({ tx, person, trace }, { id, choice }, plan) {
      if (
        plan.ended ||
        plan.canceled ||
        plan.details.request.state !== 'pending' ||
        plan.details.request.expires <= (await now(tx))
      )
        throw new Refusal('stale')
      const answer = await tx.query(
        `update decision set state=$2,responder=$3,answered_at=clock_timestamp()
          where id=$1 and state='pending' and expires_at>clock_timestamp()`,
        [id, choice === 'approve' ? 'approved' : 'rejected', person],
      )
      if (answer.rowCount !== 1) throw new Refusal('stale')
      if (plan.scope) await accept(tx, trace, plan.run, plan.endpoint, plan.scope)
      await wake(tx, plan.run)
      return { run: plan.run }
    },
  })
}
