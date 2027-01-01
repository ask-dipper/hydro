import { randomUUID } from 'node:crypto'
import {
  audit,
  checked,
  name,
  object,
  one,
  operation,
  Refusal,
  requireAccess,
  rows,
  Type,
  uuid,
  type Call,
  type Static,
  type Tx,
  type Workspace,
} from '@dipper/kernel'
import { action, settle, evidence } from './settlement.ts'
import { listEvents } from './history.ts'
import { inbox } from './inbox.ts'
import { maybeText } from './store.ts'
import { version } from './patch.ts'

const window = object({
  recovery: uuid,
  cases: uuid,
  reviewer: name,
  revision: version,
  snapshot: Type.String(),
  isolated: Type.String(),
  blockers: Type.Array(Type.String()),
  released: maybeText,
})
export type Recovery = Static<typeof window>
const select = `select id as recovery,cases,reviewer,revision,snapshot_at::text as snapshot,
 isolated_at::text as isolated,blockers,released_at::text as released from recovery_window`
export async function pendingRecovery(tx: Tx) {
  const [job] = await rows(
    tx,
    window,
    select + ' where released_at is null and superseded_at is null',
  )
  return job
}

// A host-only command. The caller must already hold the server lock and
// revoke every sign-in and device grant in this same transaction.
export async function quarantine(
  tx: Tx,
  workspace: Workspace,
  raw: { reviewer: string; revision: string; snapshot: string },
  conversations: boolean,
) {
  const { reviewer, revision, snapshot } = raw
  checked(name, reviewer)
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(snapshot) ||
    new Date(snapshot).toISOString() !==
      (snapshot.includes('.') ? snapshot : snapshot.slice(0, -1) + '.000Z') ||
    !workspace.inGroup(reviewer, 'group/admins') ||
    revision !== workspace.revision
  )
    throw new Refusal('blocked')
  const admin = await tx.query(
    'select 1 from person where name=$1 and active and $2::timestamptz<=clock_timestamp()',
    [reviewer, snapshot],
  )
  if (!admin.rowCount) throw new Refusal('blocked')
  const previous = await pendingRecovery(tx)
  const blockers: string[] = []
  if (conversations) blockers.push('conversation')
  if (
    workspace.snapshot.definitions.some(
      (d) =>
        d.kind === 'dataset' ||
        d.kind === 'routine' ||
        (d.kind === 'connection' && 'connector' in d && d.connector !== 'test'),
    )
  )
    blockers.push('data_or_routines')
  const prior =
    await tx.query(`select 1 where exists(select from record_scope) or exists(select from dataset_build)
   or exists(select from warehouse_observation) or exists(select from daily_clock)
   or exists(select from routine_version) or exists(select from run where service is not null)`)
  if (prior.rowCount) blockers.push('data_or_service_history')
  const change = await tx.query(`select 1 from administrator_recovery where revision is null`)
  if (change.rowCount) blockers.push('administrator_recovery')
  const recovery = randomUUID()
  // A backup made during recovery can itself lose later work. Preserve
  // the earlier start, extend the end, and never reuse the old decision.
  if (previous)
    await tx.query('update recovery_window set superseded_at=clock_timestamp() where id=$1', [
      previous.recovery,
    ])
  const cases = previous?.cases ?? recovery
  await tx.query(
    `insert into recovery_window(id,cases,reviewer,revision,snapshot_at,blockers)
   values($1,$2,$3,$4,least($5::timestamptz, $6::timestamptz),$7)`,
    [recovery, cases, reviewer, revision, snapshot, previous?.snapshot ?? null, blockers],
  )
  await tx.query(
    `insert into recovery_action(run,recovery,last_known)
    select run,$1,state from action_record where state in ('ready','sending','unknown')
    on conflict(run) do nothing`,
    [cases],
  )
  await tx.query(
    `update run set state='needs_review',reason='restored',authority_lost=true,held_by=null
    where id in (select c.run from recovery_action c join action_record a on a.run=c.run
      where c.recovery=$1 and a.state in ('ready','sending','unknown'))`,
    [cases],
  )
  await tx.query(
    `update decision set state='withdrawn' where state in ('pending','approved')
    and run in (select run from recovery_action where recovery=$1)`,
    [cases],
  )
  await tx.query(`update input_request set state='withdrawn' where state='pending'`)
  await tx.query(
    `update proposal set state='stale',problem='restored' where state in ('draft','publishing')`,
  )
  await tx.query('update allowance set revoked_at=clock_timestamp() where revoked_at is null')
  await tx.query('update agent_grant set revoked_at=clock_timestamp() where revoked_at is null')
  await audit(
    tx,
    {
      trace: recovery,
      operation: 'recovery.begin',
      actor: 'host',
      target: 'workspace/current',
      revision,
      run: null,
    },
    'paused',
  )
  return one(tx, window, select + ' where id=$1', [recovery])
}

const counts = object({
  total: Type.Integer(),
  unresolved: Type.Integer(),
  unsettled: Type.Integer(),
})
const overview = object({
  ...window.properties,
  ...counts.properties,
  connections: Type.Array(Type.String()),
  accounts: Type.Array(object({ connection: Type.String(), account: name })),
  active: Type.Array(object({ person: name, groups: Type.Array(Type.String()) })),
})
async function inspect(call: Call, job: Recovery, op: string) {
  const { tx, workspace, person } = call
  const target = 'workspace/current'
  requireAccess(
    person === job.reviewer &&
      workspace.inGroup(person, 'group/admins') &&
      job.revision === workspace.revision,
  )
  if (workspace.policies(op, target).length) throw new Refusal('blocked')
  const current = await one(tx, window, select + ' where id=$1', [job.recovery])
  const summary = await one(
    tx,
    counts,
    `select count(*)::int total,count(*)filter(where s.run is null)::int unresolved,
   (select count(*)::int from action_record where state not in ('happened','did_not_happen')) as unsettled
   from recovery_action c left join settlement s on s.run=c.run where c.recovery=$1`,
    [job.cases],
  )
  const people = await rows(
    tx,
    object({ person: name }),
    'select name as person from person where active order by name',
  )
  const active = people.map(({ person }) => ({ person, groups: workspace.groups(person).sort() }))
  const connections = await rows(
    tx,
    object({ connection: Type.String(), account: name }),
    `select distinct intent->>'connection' as connection,intent->>'account' as account from action_record order by 1,2`,
  )
  const known = new Set(connections.map((c) => c.connection))
  for (const d of workspace.snapshot.definitions) {
    if (d.kind !== 'connection') continue
    const connection = 'connection/' + d.name
    known.add(connection)
    if (!('account' in d)) throw new Refusal('blocked')
    const account = checked(name, d.account)
    if (!connections.some((c) => c.connection === connection && c.account === account))
      connections.push({ connection, account })
  }
  return {
    target,
    details: {
      ...current,
      ...summary,
      active,
      accounts: connections,
      connections: [...known].sort(),
    },
  }
}

// Only mounted on the isolated listener. No agent, connector, turn,
// workspace change, normal decision, or action start exists in this catalog.
export function recoveryOperations(job: Recovery) {
  const show = operation({
    name: 'recovery.show',
    effect: 'read',
    input: object({}),
    output: overview,
    authorize: (call) => inspect(call, job, 'recovery.show'),
    execute: (_, _input, review) => review.details,
  })
  const resume = operation({
    name: 'recovery.resume',
    effect: 'write',
    exclusive: true,
    input: object({
      recovery: uuid,
      evidence,
      writer_isolated: Type.Literal(true),
      access_reviewed: Type.Literal(true),
      no_missing_requests: Type.Literal(true),
    }),
    output: object({ recovery: uuid, restart_required: Type.Literal(true) }),
    authorize: (call) => inspect(call, job, 'recovery.resume'),
    decision(_call, input, { details }) {
      if (input.recovery !== details.recovery || details.released) throw new Refusal('stale')
      if (details.unresolved || details.unsettled || details.blockers.length)
        throw new Refusal('blocked')
      return {
        review: details,
        confirmation: input,
        notice:
          'Ordinary startup will be allowed. Verify every outside account for the entire loss window, including requests absent from this backup. Restart separately.',
      }
    },
    async execute({ tx, trace }, { recovery, evidence }) {
      const release = await tx.query(
        'update recovery_window set released_at=clock_timestamp(),release_trace=$2,evidence=$3 where id=$1 and released_at is null and superseded_at is null',
        [recovery, trace, evidence],
      )
      if (release.rowCount !== 1) throw new Refusal('stale')
      return { recovery, restart_required: true as const }
    },
  })
  return [
    show,
    resume,
    action,
    settle,
    listEvents,
    inbox({ accounts: new Map(), sources: new Map() }),
  ]
}
