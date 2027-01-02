import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  checked,
  currentWorkspace,
  object,
  observe,
  Refusal,
  rows,
  transaction,
  Type,
  uuid,
  type Pool,
  type Tx,
} from '@hydro/kernel'
import type { SandboxDriver, SandboxLimits } from '@hydro/sandbox'
import {
  canPreflight,
  preflightAction,
  send,
  timeoutMs,
  type Accounts,
  type Answer,
  type PreflightResult,
} from './connector.ts'
import { recordUse } from './allowance.ts'
import { authorizeAction, type Resources } from './action-authority.ts'
import { checkBudgets, reconcileBudgets, reserveBudgets } from './budget.ts'
import { validateInput, values } from './definition.ts'
import { load, reserveBuild } from './load.ts'
import type { Sources } from './pipeline.ts'
import { ask, gate } from './gates.ts'
import { awaitInformation } from './input.ts'
import { findRun, now, recordEvent, type Run } from './store.ts'

type Progress = { done: true } | { done: false; wakeAt?: number }
type Dispatch = { run: Run; attempt: number; revision: string }
type Preflight = { kind: 'preflight'; run: Run }
type CodeStep = { kind: 'code'; run: Run; revision: string }
const ref = object({ run: uuid })
const outsideRef = object({ outside_id: Type.String() })

// Order a new reservation against both other sends and the release of a blocker.
// Never keep a transaction or a worker occupied while somebody decides.
export async function lockScope(tx: Tx, scope: string) {
  await tx.query('select pg_advisory_xact_lock(hashtextextended($1,2))', [scope])
}

async function withdraw(tx: Tx, id: string) {
  await tx.query("update decision set state='withdrawn' where run=$1 and state='pending'", [id])
}

async function finish(
  tx: Tx,
  run: Run,
  trace: string,
  revision: string,
  answer: Answer,
  reason: string,
  detail?: string,
): Promise<Progress> {
  await saveOutcome(tx, run, answer, reason, detail)
  await recordEvent(tx, run, trace, revision, reason)
  return { done: true }
}

// Called under the run and overlap locks. A manual settlement releases exactly
// the same waiters as a definite answer from the receiver.
export async function saveOutcome(
  tx: Tx,
  run: Run,
  answer: Answer,
  reason: string,
  detail?: string,
) {
  const { state } = answer
  const status =
    state === 'unknown' || reason === 'overlap' || reason === 'code_unknown'
      ? 'needs_review'
      : run.canceled
        ? 'canceled'
        : state === 'happened'
          ? 'succeeded'
          : 'failed'
  if (run.intent.prompt)
    await tx.query("update input_request set state='withdrawn' where run=$1 and state='pending'", [
      run.id,
    ])
  await withdraw(tx, run.id)
  await tx.query(
    `update action_record set state=$2,outside_id=$3,
      undo_snapshot=coalesce($4,undo_snapshot),
      recovered_run=case when $2='happened' and attempts=0 then run end
      where run=$1`,
    [
      run.id,
      state,
      state === 'happened' ? answer.id : null,
      state === 'happened' && answer.snapshot ? answer.snapshot : null,
    ],
  )
  await reconcileBudgets(tx, run.id, state, state === 'happened' ? answer.charged : undefined)
  await tx.query(
    'update run set state=$2,reason=$3,detail=coalesce($4,detail),held_by=null where id=$1',
    [run.id, status, reason, detail ?? null],
  )
  if (state !== 'unknown') await wakeHeld(tx, run.id)
}

async function wakeHeld(tx: Tx, run: string) {
  await tx.query(
    `insert into outbox(run,kind)
    select id,'wake' from run where held_by=$1 and state='waiting'`,
    [run],
  )
}

async function reserve(
  tx: Tx,
  id: string,
  trace: string,
  resources: Resources,
  preflight?: PreflightResult,
): Promise<Progress | Dispatch | Preflight | CodeStep | Awaited<ReturnType<typeof reserveBuild>>> {
  const { sources } = resources
  const workspace = await currentWorkspace(tx)
  const { revision } = workspace
  const run = await findRun(tx, id, true)
  if (!run) return reserveBuild(tx, workspace, id, trace, sources)
  if (run.action_state !== 'ready' && run.action_state !== 'sending') return { done: true }
  await lockScope(tx, run.scope)
  const retry = run.action_state === 'sending'
  // A lost permission or cancellation can stop the next send. It cannot establish
  // what happened on a previous send whose reply we never recorded.
  const stop = (reason: string, detail?: string) =>
    finish(
      tx,
      run,
      trace,
      revision,
      { state: retry ? 'unknown' : 'did_not_happen' },
      reason,
      detail,
    )
  if (run.canceled) return stop('canceled')
  if (run.authority_lost || run.access_ended) return stop('forbidden')
  let authority
  try {
    authority = await authorizeAction(tx, run, workspace, resources, trace)
  } catch (error) {
    if (error instanceof Refusal) return stop(error.code)
    throw error
  }
  if (run.intent.prompt && run.information?.state !== 'answered') {
    if (retry) return stop('input_missing')
    const wait = await awaitInformation(tx, run, trace, revision, run.intent.prompt)
    if ('reason' in wait) return stop(wait.reason)
    return { done: false, wakeAt: wait.wakeAt }
  }
  if (run.intent.code && !run.code_step) {
    if (retry) return stop('step_missing')
    if (run.code_step_attempted)
      return stop(
        'code_unknown',
        'Networked code step was interrupted and will not be retried automatically.',
      )
    return { kind: 'code', run, revision }
  }
  if (run.intent.code && run.code_step?.state === 'failed') {
    return stop(run.code_step.limit_hit ? 'code_' + run.code_step.limit_hit : 'code_failed')
  }
  const [blocker] = await rows(
    tx,
    ref,
    `select run from action_record where overlap_key=$1
    and run<>$2 and state in ('sending','unknown')`,
    [run.scope, id],
  )
  if (blocker) {
    await withdraw(tx, id)
    await tx.query("update run set state='waiting',reason='held',held_by=$2 where id=$1", [
      id,
      blocker.run,
    ])
    await recordEvent(tx, run, trace, revision, 'held', 'run/' + blocker.run)
    return { done: false }
  }
  if (
    !retry &&
    preflight === undefined &&
    canPreflight(resources.accounts, run.intent, run.endpoint)
  )
    return { kind: 'preflight', run }
  if (preflight?.eligibility && !preflight.eligibility.eligible)
    return stop('ineligible', preflight.eligibility.reason ?? 'Action is not eligible.')
  let externalPrior: string[] = []
  if (preflight && preflight.provider_ids.length > 0) {
    const known = await rows(
      tx,
      outsideRef,
      'select outside_id from action_record where overlap_key=$1 and outside_id is not null',
      [run.scope],
    )
    const knownSet = new Set(known.map((k) => k.outside_id))
    externalPrior = preflight.provider_ids.filter((pid) => !knownSet.has(pid))
  }
  const prior = await rows(
    tx,
    ref,
    `select run from action_record
    where overlap_key=$1 and state='happened'
      and not exists (select 1 from action_undo u where u.original_run=action_record.run and u.state='happened')
    union select blocker as run from cleared_hold where held=$2 order by run`,
    [run.scope, id],
  )
  if (run.routine && (prior.length || externalPrior.length)) {
    await tx.query('update run set review_prior=$2,external_prior=$3 where id=$1', [
      id,
      prior.map((p) => p.run),
      externalPrior,
    ])
    return stop('overlap')
  }
  if (run.routine && authority.confirm) return stop('blocked')
  const subject = run.service ? { service: run.service } : run.owner
  const budgetCheck = await checkBudgets(tx, workspace, run, subject)
  if (budgetCheck.kind === 'stop') return stop('budget_exceeded', budgetCheck.detail)
  const requiredGroups = [...new Set([...authority.groups, ...budgetCheck.approvals])].sort()
  const next = await gate(
    tx,
    workspace,
    run,
    requiredGroups,
    prior.map((p) => p.run),
    authority.covered,
    authority.confirm,
    externalPrior,
  )
  if (retry && next.kind !== 'send') return stop('decision_changed')
  switch (next.kind) {
    case 'stop':
      return stop(next.reason)
    case 'wait':
      return { done: false, wakeAt: next.decision.expires }
    case 'ask': {
      const decision = await ask(tx, run, revision, next)
      await tx.query(
        "update run set state='waiting',reason=$2,external_prior=$3,held_by=null where id=$1",
        [id, next.question.kind, externalPrior],
      )
      await recordEvent(tx, run, trace, revision, 'pending', next.question.kind + '/' + decision.id)
      return { done: false, wakeAt: decision.wakeAt }
    }
    case 'send':
      break
  }
  if (retry) {
    const { remembered } = authority
    if (!remembered) return stop('unsafe_retry')
    if (
      run.first_sent === null ||
      (await now(tx)) + timeoutMs >= run.first_sent + remembered * 1000
    )
      return stop('expired_key')
  }
  if (authority.covered && !prior.length && !externalPrior.length)
    await recordUse(tx, run, trace, revision)
  if (budgetCheck.reservations.length > 0) await reserveBudgets(tx, id, budgetCheck.reservations)
  await tx.query(
    `update action_record set state='sending',attempts=attempts+1,
    first_sent_at=coalesce(first_sent_at,clock_timestamp()) where run=$1`,
    [id],
  )
  await tx.query(
    "update run set state='running',reason=null,external_prior=$2,held_by=null where id=$1",
    [id, externalPrior],
  )
  await recordEvent(tx, run, trace, revision, retry ? 'retrying' : 'sending')
  return { run, attempt: run.attempts + 1, revision }
}

function sandboxLimitsFor(
  limits: NonNullable<NonNullable<Run['intent']['code']>['limits']> | undefined,
): SandboxLimits {
  return {
    ...(limits?.cpu_seconds !== undefined && { cpuSeconds: limits.cpu_seconds }),
    ...(limits?.memory_mb !== undefined && { memoryMb: limits.memory_mb }),
    ...(limits?.disk_mb !== undefined && { diskMb: limits.disk_mb }),
    ...(limits?.timeout_ms !== undefined && { timeoutMs: limits.timeout_ms }),
    ...(limits?.max_pids !== undefined && { maxPids: limits.max_pids }),
    ...(limits?.max_output_bytes !== undefined && { maxOutputBytes: limits.max_output_bytes }),
  }
}

async function runCodeStep(
  pool: Pool,
  sandbox: SandboxDriver | undefined,
  run: Run,
  trace: string,
  revision: string,
): Promise<boolean> {
  const step = run.intent.code
  if (!step) return false
  const fail = (
    limitHit: string,
    durationMs: number,
    reason: string,
    detail?: string,
    egress: unknown[] = [],
  ) =>
    transaction(pool, async (tx) => {
      const current = await findRun(tx, run.id, true)
      if (!current || current.action_state !== 'ready' || current.code_step) return false
      await tx.query(
        `insert into code_step(run,step_id,state,limit_hit,duration_ms,egress)
        values ($1,$2,'failed',$3,$4,$5) on conflict (run) do nothing`,
        [run.id, step.id, limitHit, durationMs, JSON.stringify(egress)],
      )
      await finish(tx, current, trace, revision, { state: 'did_not_happen' }, reason, detail)
      return false
    })

  if (!sandbox) {
    return fail('runtime_missing', 0, 'code_runtime_missing', 'Sandbox driver is not configured.')
  }
  if (step.network?.length) {
    await transaction(pool, async (tx) => {
      await tx.query('insert into code_step_attempt(run) values ($1) on conflict do nothing', [
        run.id,
      ])
    })
  }
  const res = await sandbox.run({
    code: step.code,
    input: run.intent.input,
    ...(step.network && { network: step.network }),
    limits: sandboxLimitsFor(step.limits),
  })
  if (!res.ok) {
    return fail(
      res.limit,
      res.durationMs,
      'code_' + res.limit,
      res.stderr.trim().slice(0, 512) || `Code step stopped by limit: ${res.limit}`,
      res.egress,
    )
  }
  let parsed: Record<string, string | number>
  try {
    parsed = checked(values, JSON.parse(res.stdout.trim()))
    validateInput(step.output, parsed)
  } catch {
    return fail(
      'invalid_output',
      res.durationMs,
      'invalid_step_output',
      'Code step output did not match its declared schema.',
      res.egress,
    )
  }
  return transaction(pool, async (tx) => {
    const current = await findRun(tx, run.id, true)
    if (!current || current.action_state !== 'ready' || current.code_step) return false
    await tx.query(
      `insert into code_step(run,step_id,state,output,duration_ms,egress)
      values ($1,$2,'succeeded',$3,$4,$5) on conflict (run) do nothing`,
      [run.id, step.id, parsed, res.durationMs, JSON.stringify(res.egress)],
    )
    await recordEvent(tx, current, trace, revision, 'code_succeeded', 'step/' + step.id)
    return true
  })
}

export function advance(
  pool: Pool,
  accounts: Accounts,
  sources: Sources = new Map(),
  sandbox?: SandboxDriver,
) {
  return async (id: string): Promise<Progress> => {
    const trace = randomUUID()
    const report = observe(pool, trace, 'run.advance', id)
    try {
      let next = await transaction(pool, (tx) => reserve(tx, id, trace, { accounts, sources }))
      if ('kind' in next && next.kind === 'code') {
        const continued = await runCodeStep(pool, sandbox, next.run, trace, next.revision)
        if (!continued) {
          report('stopped')
          return { done: true }
        }
        next = await transaction(pool, (tx) => reserve(tx, id, trace, { accounts, sources }))
      }
      if ('kind' in next && next.kind === 'preflight') {
        const check = await preflightAction(
          accounts,
          next.run.intent,
          next.run.endpoint,
          next.run.key,
        )
        next = await transaction(pool, (tx) => reserve(tx, id, trace, { accounts, sources }, check))
      }
      if ('done' in next) {
        report(next.done ? 'stopped' : 'waiting')
        return next
      }
      if ('kind' in next) {
        report('retry')
        return { done: false }
      }
      if ('build' in next) {
        report(await load(pool, next, trace, sources), id, next.attempt)
        return { done: true }
      }
      const { answer, progress } = await deliver(pool, accounts, trace, next)
      report(answer.state, id, next.attempt)
      return progress
    } catch (error) {
      report('retry')
      throw error
    }
  }
}

async function deliver(pool: Pool, accounts: Accounts, trace: string, next: Dispatch) {
  // Only here, after the reservation and its evidence committed, can the
  // credential leave the server. Use the immutable intent and outside key.
  const { run, attempt, revision } = next
  const { id } = run
  const answer = await send(accounts, run.intent, run.endpoint, run.key, attempt)
  const save = () =>
    transaction(pool, async (tx): Promise<Progress> => {
      const current = await findRun(tx, id, true)
      // We may have lost the commit response, not the commit.
      if (
        current?.attempts === attempt &&
        current.action_state === answer.state &&
        (answer.state !== 'happened' || answer.id === current.outside_id)
      )
        return { done: true }
      if (!current || current.action_state !== 'sending' || current.attempts !== attempt)
        throw new Error('Lost dispatch reservation')
      await lockScope(tx, current.scope)
      if (answer.state === 'unknown' && attempt === 1 && current.remembered && !current.canceled) {
        await recordEvent(tx, current, trace, revision, 'interrupted')
        return { done: false, wakeAt: (await now(tx)) + 250 }
      }
      return finish(tx, current, trace, revision, answer, answer.state)
    })
  // Retry the local commit while we still have the answer. If the database
  // stays down, durable recovery will inspect the saved reservation instead.
  for (let retry = 0; ; retry++) {
    try {
      return { answer, progress: await save() }
    } catch (error) {
      if (retry === 2) throw error
      await delay(50 * (retry + 1))
    }
  }
}
