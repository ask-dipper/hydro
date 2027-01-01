import { randomUUID } from 'node:crypto'
import {
  activeAdmins,
  name,
  object,
  operation,
  Refusal,
  requireAccess,
  rows,
  Type,
  uuid,
  Workspace,
  type Call,
  type Static,
  type Tx,
} from '@dipper/kernel'
import { readableEdits } from './guidance.ts'
import { checkRoutineEdits, impact, impacts } from './routine.ts'
import { isActive } from './gates.ts'
import { checkContracts } from './definition.ts'
import {
  address,
  apply,
  canPublish,
  diff,
  edit,
  patch,
  required,
  root,
  sensitive,
  version,
} from './patch.ts'
import { maybeId, maybeText, now } from './store.ts'

const ref = object({ change: uuid })
const draft = object({
  change: uuid,
  base: version,
  proposer: name,
  edits: Type.Array(edit),
  recipients: Type.Array(address),
  expires: Type.Integer(),
  state: Type.String(),
  publisher: maybeText,
  revision: maybeText,
  problem: maybeText,
  authorization: maybeId,
  authorized_at: Type.Union([Type.Integer(), Type.Null()]),
})
const select = `select id as change,base,proposer,edits,recipients,state,publisher,revision,problem,
  floor(extract(epoch from expires_at)*1000)::float8 as expires,approval_trace as "authorization",
  floor(extract(epoch from authorized_at)*1000)::float8 as authorized_at from proposal`
const choice = Type.Union([Type.Literal('approve'), Type.Literal('reject')])
const endorsement = object({ recipient: address, responder: name, choice })
export type Draft = Static<typeof draft>

export async function findDraft(tx: Tx, id: string, lock = false) {
  const [proposal] = await rows(tx, draft, select + ' where id=$1' + (lock ? ' for update' : ''), [
    id,
  ])
  requireAccess(proposal !== undefined)
  return proposal
}

function endorsements(tx: Tx, change: string) {
  return rows(
    tx,
    endorsement,
    'select recipient,responder,choice from proposal_answer where proposal=$1 order by recipient',
    [change],
  )
}

function mayReview({ person, workspace }: Call, p: Draft, recipient: string) {
  return (
    p.proposer !== person &&
    workspace.revision === p.base &&
    p.recipients.includes(recipient) &&
    workspace.inGroup(person, recipient) &&
    !workspace.policies('change.decide', root).length
  )
}

async function details(call: Call, p: Draft, publishing = false) {
  requireAccess(readableEdits(call, p.edits))
  const answers = await endorsements(call.tx, p.change)
  const { workspace, person } = call
  const affected =
    workspace.revision === p.base && p.state === 'draft'
      ? impacts(
          workspace,
          new Workspace(apply(workspace.snapshot, p.edits)),
          publishing ? person : undefined,
        )
      : []
  const [source] = await rows(
    call.tx,
    proposalSource,
    'select question,trace from proposal_source where proposal=$1',
    [p.change],
  )
  return { ...p, authority: sensitive(p.edits), answers, affected, ...(source && { source }) }
}
const proposalSource = object({ question: uuid, trace: uuid })
const review = object({
  ...draft.properties,
  source: Type.Optional(proposalSource),
  authority: Type.Boolean(),
  answers: Type.Array(endorsement),
  affected: Type.Array(impact),
})

export function proposalAccess({ workspace, person }: Call) {
  requireAccess(
    workspace.allows(person, 'change.propose', root) ||
      workspace.allows(person, 'change.publish', root),
  )
  if (workspace.policies('change.propose', root).length) throw new Refusal('blocked')
  return { target: root }
}

export async function submit(call: Call, input: Static<typeof patch>) {
  const { tx, workspace, person } = call
  const edits = diff(workspace.snapshot, input)
  const next = apply(workspace.snapshot, edits)
  requireAccess(readableEdits(call, edits))
  await checkContracts(tx, next)
  const recipients = required(workspace, edits)
  const change = randomUUID()
  await tx.query('insert into proposal(id,base,proposer,edits,recipients) values($1,$2,$3,$4,$5)', [
    change,
    workspace.revision,
    person,
    JSON.stringify(edits),
    recipients,
  ])
  return { change }
}

export const propose = operation({
  name: 'change.propose',
  description: 'Propose a reviewed workspace edit at a known base revision. Never publishes it.',
  delegation: 'operation',
  effect: 'write',
  input: patch,
  output: ref,
  authorize: proposalAccess,
  execute: submit,
})

export const showChange = operation({
  name: 'change.show',
  effect: 'read',
  input: ref,
  output: review,
  async authorize(call, { change }) {
    const p = await findDraft(call.tx, change)
    requireAccess(
      (p.proposer === call.person && call.workspace.allows(call.person, 'change.read', root)) ||
        canPublish(call.workspace, call.person, p.edits) ||
        p.recipients.some((group) => mayReview(call, p, group)),
    )
    if (call.workspace.policies('change.show', root).length) throw new Refusal('blocked')
    return { target: 'change/' + change, p }
  },
  execute: (call, _input, { p }) => details(call, p),
})

export const publicationItem = object({
  request: object({
    kind: Type.Literal('publication'),
    id: uuid,
    recipient: address,
    expires: Type.Integer(),
    run: Type.Null(),
  }),
  proposer: name,
  targets: Type.Array(address),
  authority: Type.Boolean(),
})
const requestRow = object({
  id: uuid,
  recipient: address,
  expires: Type.Integer(),
  proposer: name,
  targets: Type.Array(address),
})
export async function publicationInbox(call: Call, limit: number, offset: number) {
  const { tx, workspace, person } = call
  if (
    limit <= 0 ||
    workspace.policies('change.show', root).length ||
    workspace.policies('change.decide', root).length
  )
    return []
  // Proposals may contain hidden notes. Check access before exposing even
  // their titles or counting an item towards the requested page.
  const results = []
  let skip = offset
  for (let start = 0; results.length < limit; start += 100) {
    const pending = await rows(
      tx,
      requestRow,
      `select p.id,g.recipient,p.proposer,
    floor(extract(epoch from p.expires_at)*1000)::float8 as expires,
    array(select e->>'target' from jsonb_array_elements(p.edits) e) as targets
    from proposal p cross join lateral unnest(p.recipients) g(recipient)
    where p.base=$1 and p.state='draft' and p.proposer<>$2 and p.expires_at>clock_timestamp()
    and g.recipient=any($3) and not exists
      (select 1 from proposal_answer a where a.proposal=p.id and a.recipient=g.recipient)
    order by p.expires_at,p.id,g.recipient limit $4 offset $5`,
      [workspace.revision, person, workspace.groups(person), 100, start],
    )

    for (const { id, recipient, expires, proposer, targets } of pending) {
      const { edits } = await findDraft(tx, id)
      if (!readableEdits(call, edits)) continue
      if (skip > 0) {
        skip--
        continue
      }
      results.push({
        request: { kind: 'publication' as const, id, recipient, expires, run: null },
        proposer,
        targets,
        authority: sensitive(edits),
      })
      if (results.length === limit) break
    }
    if (pending.length < 100) break
  }
  return results
}

export const decideChange = operation({
  name: 'change.decide',
  effect: 'write',
  input: object({ change: uuid, recipient: address, choice }),
  output: ref,
  async authorize(call, { change, recipient }) {
    const p = await findDraft(call.tx, change, true)
    requireAccess(
      mayReview(call, p, recipient) && !call.workspace.policies('change.show', root).length,
    )
    return { target: 'change/' + change, review: await details(call, p) }
  },
  decision(_call, input, { review }) {
    return { input, review }
  },
  async execute({ tx, person, trace }, { change, recipient, choice }, { review }) {
    if (
      review.state !== 'draft' ||
      review.expires <= (await now(tx)) ||
      review.answers.some((a) => a.recipient === recipient)
    )
      throw new Refusal('stale')
    await tx.query(
      'insert into proposal_answer(proposal,recipient,responder,choice,trace) values($1,$2,$3,$4,$5)',
      [change, recipient, person, choice, trace],
    )
    if (choice === 'reject')
      await tx.query("update proposal set state='declined' where id=$1", [change])
    return { change }
  },
})

// Run at submission and again at activation, always under the *old* authority.
export async function authorizePublication(tx: Tx, workspace: Workspace, person: string, p: Draft) {
  if (p.base !== workspace.revision || p.expires <= (await now(tx))) throw new Refusal('stale')
  requireAccess((await isActive(tx, person)) && canPublish(workspace, person, p.edits))
  const next = apply(workspace.snapshot, p.edits)
  checkRoutineEdits(workspace, new Workspace(next), person)
  await checkContracts(tx, next)
  const answers = await endorsements(tx, p.change)
  for (const recipient of required(workspace, p.edits)) {
    const answer = answers.find((a) => a.recipient === recipient)
    if (
      !answer ||
      answer.choice !== 'approve' ||
      answer.responder === person ||
      answer.responder === p.proposer ||
      !workspace.inGroup(answer.responder, recipient) ||
      !(await isActive(tx, answer.responder))
    )
      throw new Refusal('approval_required')
  }
  if ((await activeAdmins(tx, new Workspace(next))).length === 0) throw new Refusal('last_admin')
  return next
}

export function publish(enabled: boolean) {
  return operation({
    name: 'change.publish',
    effect: 'write',
    input: ref,
    output: ref,
    async authorize(call, { change }) {
      const p = await findDraft(call.tx, change, true)
      requireAccess(canPublish(call.workspace, call.person, p.edits))
      if (call.workspace.policies('change.show', root).length) throw new Refusal('blocked')
      if (!enabled) throw new Refusal('not_configured')
      return { target: 'change/' + change, review: await details(call, p, true) }
    },
    decision(_call, _input, { review }) {
      return review
    },
    async execute({ tx, workspace, person, trace }, { change }, { review }) {
      if (review.state !== 'draft') throw new Refusal('stale')
      await authorizePublication(tx, workspace, person, review)
      await tx.query(
        `update proposal set state='publishing',publisher=$2,authorized_at=clock_timestamp(),
        approval_trace=$3,problem=null where id=$1`,
        [change, person, trace],
      )
      return { change }
    },
  })
}
