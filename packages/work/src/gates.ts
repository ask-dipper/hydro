import { randomUUID } from 'node:crypto'
import { approvalGroups, one, object, Type, type Tx, type Workspace } from '@hydro/kernel'
import { history, now, type Decision, type Run } from './store.ts'

type Waiting = Pick<Run, 'id' | 'owner' | 'agent' | 'agent_grant' | 'information'>
interface Question {
  kind: Decision['kind']
  recipient: string
}
export type Gate =
  | { kind: 'send' }
  | { kind: 'stop'; reason: 'rejected' | 'expired' }
  | { kind: 'wait'; decision: Decision }
  | { kind: 'ask'; question: Question; prior: string[]; externalPrior: string[] }

const active = object({ active: Type.Boolean() })
export async function isActive(tx: Tx, person: string) {
  return (
    await one(
      tx,
      active,
      'select exists(select 1 from person where name=$1 and active for share) as active',
      [person],
    )
  ).active
}

// Used both to route a question and when activating new rules. Match the
// pinned work, never the current body of a function with the same name.
export function requestsApproval(
  workspace: Workspace,
  recipient: string,
  intent: { function: string; action: string; connection: string },
  dataset?: string | null,
) {
  const policies = [
    ...workspace.policies('run.start', 'function/' + intent.function),
    ...workspace.policies('network.egress', 'function/' + intent.function),
    ...workspace.policies(intent.action, intent.connection),
    ...(dataset ? workspace.policies('dataset.build', 'dataset/' + dataset) : []),
  ]
  const budgetApproves = workspace
    .budgets(undefined, intent.action)
    .some((b) =>
      b.thresholds.some((t) => 'require_approval' in t && t.require_approval === recipient),
    )
  return (
    !policies.some((p) => 'block' in p.rule) &&
    (policies.some((p) => approvalGroups(p.rule).includes(recipient)) || budgetApproves)
  )
}

// The answer covers exactly the set of previous effects shown, not a blanket
// permission to repeat this action. A new effect also invalidates old approvals.
export async function gate(
  tx: Tx,
  workspace: Workspace,
  run: Waiting,
  groups: string[],
  prior: string[],
  covered: boolean,
  requireConfirmation = false,
  externalPrior: string[] = [],
): Promise<Gate> {
  const decisions = await history(tx, run.id)
  if (decisions.some((d) => d.state === 'rejected')) return { kind: 'stop', reason: 'rejected' }
  const pending = decisions.find((d) => d.state === 'pending')
  if (pending && pending.expires <= (await now(tx))) {
    await tx.query("update decision set state='expired' where id=$1", [pending.id])
    return { kind: 'stop', reason: 'expired' }
  }
  const required: Question[] = groups.map((recipient) => ({ kind: 'approval', recipient }))
  if (
    prior.length ||
    externalPrior.length ||
    requireConfirmation ||
    (run.agent !== null && !covered)
  )
    required.unshift({ kind: 'confirmation', recipient: 'person/' + run.owner })
  const answered = new Set<string>()
  for (const decision of decisions) {
    if (decision.state !== 'approved' && decision.state !== 'pending') continue
    const { kind, recipient, responder } = decision
    if (
      required.some((q) => q.kind === kind && q.recipient === recipient) &&
      prior.length === decision.prior.length &&
      prior.every((id, i) => id === decision.prior[i]) &&
      externalPrior.length === decision.external_prior.length &&
      externalPrior.every((id, i) => id === decision.external_prior[i])
    ) {
      if (decision.state === 'pending') continue
      if (
        responder &&
        (kind === 'confirmation'
          ? responder === run.owner
          : run.information?.responder !== responder &&
            workspace.inGroup(responder, recipient) &&
            (await isActive(tx, responder)))
      ) {
        answered.add(recipient)
        continue
      }
    }
    await tx.query("update decision set state='withdrawn' where id=$1", [decision.id])
    decision.state = 'withdrawn'
  }
  const question = required.find((q) => !answered.has(q.recipient))
  if (pending?.state === 'pending') {
    if (question?.recipient === pending.recipient && question.kind === pending.kind)
      return { kind: 'wait', decision: pending }
    await tx.query("update decision set state='withdrawn' where id=$1", [pending.id])
  }
  return question ? { kind: 'ask', question, prior, externalPrior } : { kind: 'send' }
}

const deadline = object({ wakeAt: Type.Integer() })
export async function ask(
  tx: Tx,
  run: Waiting,
  revision: string,
  gate: Extract<Gate, { kind: 'ask' }>,
) {
  const id = randomUUID()
  const { kind, recipient } = gate.question
  const { wakeAt } = await one(
    tx,
    deadline,
    `
    insert into decision(id,run,kind,recipient,prior,external_prior,requested_revision,expires_at)
    values ($1,$2,$3,$4,$5,$6,$7,least(clock_timestamp()+interval '24 hours',
      (select expires_at from agent_grant where id=$8)))
    returning floor(extract(epoch from expires_at)*1000)::float8 as "wakeAt"`,
    [id, run.id, kind, recipient, gate.prior, gate.externalPrior, revision, run.agent_grant],
  )
  return { id, wakeAt }
}
