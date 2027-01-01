import {
  name,
  object,
  rows,
  Type,
  uuid,
  type Tx,
  type Workspace,
  type Subject,
} from '@dipper/kernel'
import { requestsApproval } from './gates.ts'

// `r` is the run and `a` its action, if any. A load has none. An outside action
// may still be retried while it is `sending`.
const unfinished = `(a.state in ('ready','sending') or
  (a.state is null and r.state in ('waiting','running')))`

// Called with the workspace write lock. Do not revive pending actions or prior
// authorizations by reactivating a person before the worker next gets a turn.
export async function suspendWork(tx: Tx, person: string) {
  await tx.query(
    'update allowance set revoked_at=clock_timestamp() where owner=$1 and revoked_at is null',
    [person],
  )
  await tx.query(
    'update agent_grant set revoked_at=clock_timestamp() where person=$1 and revoked_at is null',
    [person],
  )
  await tx.query(
    `update proposal set state='stale',problem='forbidden'
    where state in ('draft','publishing') and (publisher=$1 or
    exists(select 1 from proposal_answer where proposal=proposal.id and responder=$1))`,
    [person],
  )
  await tx.query(
    `update run set authority_lost=true where owner=$1
    and state in ('queued','running','waiting')`,
    [person],
  )
  await tx.query(
    `update input_request i set state='withdrawn' from run r
    where r.id=i.run and r.owner=$1 and i.state='pending'`,
    [person],
  )
  await tx.query(
    `update decision d set state='withdrawn'
    from run r left join action_record a on a.run=r.id
    where r.id=d.run and ((r.owner=$1 and d.state='pending') or
     (d.responder=$1 and d.state='approved' and ${unfinished}))`,
    [person],
  )
  await tx.query(
    `insert into outbox(run,kind)
    select id,'wake' from run r where state='waiting' and (owner=$1 or
    exists(select 1 from decision where run=r.id and responder=$1))`,
    [person],
  )
}

const optionalName = Type.Union([name, Type.Null()])
const pendingWork = object({
  run: uuid,
  owner: optionalName,
  service: optionalName,
  agent: optionalName,
  decision: Type.Union([uuid, Type.Null()]),
  responder: optionalName,
  recipient: Type.Union([Type.String(), Type.Null()]),
  function: name,
  action: Type.String(),
  connection: Type.String(),
  dataset: optionalName,
})

// A held run does not look at its approvals. A queued wake can miss a
// membership or policy change that is quickly reversed. Check the grants
// on the pinned operation under the workspace write lock, in the same
// transaction that changes them. Lock those runs against an in-flight
// outcome being saved. Live eligibility is still checked at use.
export async function recheckGrants(tx: Tx, next: Workspace) {
  const work = await rows(
    tx,
    pendingWork,
    `
    select r.id as run,r.owner,r.service,r.agent,d.id as decision,d.responder,d.recipient,
      coalesce(a.intent,b.intent)->>'function' as function,
      coalesce(a.intent,b.intent)->>'action' as action,
      coalesce(a.intent,b.intent)->>'connection' as connection,
      b.plan->>'dataset' as dataset
    from run r
    left join decision d on d.run=r.id and d.kind='approval' and d.state in ('pending','approved')
    left join action_record a on a.run=r.id
    left join dataset_build b on b.run=r.id
    where r.state in ('queued','waiting','running') and (a.state in ('ready','sending') or b.run is not null)
    for no key update of r`,
  )
  const stopped = new Set<string>()
  const withdrawn: string[] = []
  for (const item of work) {
    const principal: Subject | null = item.service ? { service: item.service } : item.owner
    if (!principal) throw new Error('Missing run principal')
    if (
      !next.allows(principal, 'run.start', 'function/' + item.function) ||
      !next.allows(principal, item.action, item.connection) ||
      (item.dataset && !next.allows(principal, 'dataset.build', 'dataset/' + item.dataset)) ||
      (item.agent && !next.allows(principal, 'agent.use', 'agent/' + item.agent))
    )
      stopped.add(item.run)
    if (
      item.decision &&
      item.recipient &&
      ((item.responder !== null && !next.inGroup(item.responder, item.recipient)) ||
        !requestsApproval(next, item.recipient, item, item.dataset))
    )
      withdrawn.push(item.decision)
  }
  if (stopped.size)
    await tx.query(
      `update run set access_ended=$2 where id=any($1::uuid[]) and access_ended is null
          and state in ('queued','waiting','running')`,
      [[...stopped], next.revision],
    )
  // A late wake still owes an expired question a terminal failure. Never
  // turn that failure into permission by withdrawing the expired request.
  if (withdrawn.length)
    await tx.query(
      `update decision set state='withdrawn' where id=any($1::uuid[]) and
       (state='approved' or (state='pending' and date_trunc('milliseconds',expires_at)>clock_timestamp()))`,
      [withdrawn],
    )
}
