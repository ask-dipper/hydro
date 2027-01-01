/**
 * The rules. Postgres is the truth about every refund; DBOS only decides when advance() is called.
 * Specs: docs/concepts/work/action-record.md, work/run.md, kernel/approval.md
 */
import { randomBytes } from 'node:crypto'
import { inTransaction, type Pool, type Tx } from './db.ts'
import { crashPoint } from './crash.ts'

export type ActionState = 'ready' | 'sending' | 'happened' | 'did_not_happen' | 'unknown'
export type RunStatus = 'queued' | 'running' | 'waiting' | 'needs_review' | 'succeeded' | 'failed' | 'canceled'
export type WaitingOn =
  | { for: 'approval'; approval: string; group: string }
  | { for: 'earlier_attempt'; record: string }
  | { for: 'repeat_decision'; records: string[] }
export type Action = {
  id: string; run: string; action: string; connection: string; account: string
  input: { order: string; cents: number }; sameness: string; outside_key: string
  state: ActionState; reason: string | null; waiting_on: WaitingOn | null
  held_by: string[]; repeat_ok: string[]; attempts: number; first_sent_at: Date | null
  checked: unknown; outside_id: string | null; settled_by: string | null; evidence: string | null
  root: string; rerun_of: string | null; requested_by: string; cancel_requested: boolean
}
export type Step = { done: true; state: ActionState } | { done: false; wakeAt: number | null }
type Decision =
  | { send: true; action: Action; first: boolean }
  | { send: false; step: Step }

export class Refused extends Error {}

const ACTION = 'shop.create_refund'
const newId = (prefix: string) => `${prefix}_${randomBytes(4).toString('hex')}`

export function statusOf(a: Pick<Action, 'state' | 'cancel_requested' | 'waiting_on'>): RunStatus {
  switch (a.state) {
    case 'unknown': return 'needs_review'
    case 'sending': return 'running'
    case 'happened': return a.cancel_requested ? 'canceled' : 'succeeded'
    case 'did_not_happen': return a.cancel_requested ? 'canceled' : 'failed'
    case 'ready': return a.waiting_on ? 'waiting' : 'queued'
  }
}

export type KernelOptions = { shopUrl?: string; approvalTtlMs?: number; requestTimeoutMs?: number }

export function createKernel(pool: Pool, options: KernelOptions = {}) {
  const shopUrl = options.shopUrl ?? 'http://127.0.0.1:55433'
  const approvalTtlMs = options.approvalTtlMs ?? 7 * 86_400_000
  const requestTimeoutMs = options.requestTimeoutMs ?? 10_000

  // ---- small helpers -------------------------------------------------------

  const audit = (tx: Tx, run: string | null, who: string, what: string, detail: object = {}) =>
    tx.query('insert into audit_event (run, who, what, detail) values ($1,$2,$3,$4)', [run, who, what, detail])

  const wake = (tx: Tx, run: string) =>
    tx.query(`insert into outbox (run, kind) values ($1,'wake')`, [run])

  const can = async (tx: Tx, person: string, operation: string): Promise<boolean> =>
    (await tx.query(
      `select 1 from person p join member m on m.person = p.name join allows a on a.grp = m.grp
       where p.name = $1 and p.active and a.operation = $2`, [person, operation])).rowCount! > 0

  const inGroup = async (tx: Tx, person: string, group: string): Promise<boolean> =>
    (await tx.query(
      `select 1 from person p join member m on m.person = p.name
       where p.name = $1 and p.active and m.grp = $2`, [person, group])).rowCount! > 0

  /** Locks are always taken in this order: authority, then sameness, then the rows. */
  async function lockAction(tx: Tx, run: string): Promise<Action> {
    await tx.query('select 1 from authority for share')
    const found = await tx.query('select sameness from action_record where run = $1', [run])
    if (!found.rowCount) throw new Refused(`There is no run ${run}`)
    await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [found.rows[0].sameness])
    const { rows } = await tx.query(
      `select a.*, r.root, r.rerun_of, r.requested_by, r.cancel_requested
       from action_record a join run r on r.id = a.run where a.run = $1 for update of a, r`, [run])
    return rows[0]
  }

  /** Every way out of "sending" or "unknown" goes through here, so held attempts always hear about it. */
  async function move(tx: Tx, a: Action, state: ActionState, reason: string | null, who = 'platform', extra: object = {}) {
    await tx.query('update action_record set state=$2, reason=$3, waiting_on=null where id=$1', [a.id, state, reason])
    if (state === 'did_not_happen') {
      await tx.query(`update approval set state='withdrawn' where action_record=$1 and state='pending'`, [a.id])
    }
    await audit(tx, a.run, who, state, { ...(reason ? { reason } : {}), ...extra })
    if (state === 'happened' || state === 'did_not_happen') {
      const held = await tx.query(
        `select run from action_record where state='ready' and $1 = any(held_by)`, [a.id])
      for (const { run } of held.rows) await wake(tx, run)
    }
  }

  // ---- what people can do --------------------------------------------------

  type NewRun = { by: string; connection: string; input: { order: string; cents: number }; rerunOf?: Action }

  async function insertRun(tx: Tx, n: NewRun): Promise<string> {
    if (!Number.isSafeInteger(n.input.cents) || n.input.cents <= 0) throw new Refused('The amount must be more than zero')
    if (!n.input.order) throw new Refused('Name the order')
    if (!await can(tx, n.by, ACTION)) throw new Refused(`${n.by} may not issue refunds`)
    // A rerun repeats the original, so it keeps the original's account even if the connection moved.
    const account = n.rerunOf?.account
      ?? (await tx.query('select account from connection where name=$1', [n.connection])).rows[0]?.account
    if (!account) throw new Refused(`There is no connection ${n.connection}`)
    const run = newId('run'), record = newId('act')
    const input = { order: n.input.order, cents: n.input.cents }
    await tx.query('insert into run (id, root, rerun_of, requested_by) values ($1,$2,$3,$4)',
      [run, n.rerunOf?.root ?? run, n.rerunOf?.run ?? null, n.by])
    await tx.query(
      `insert into action_record (id, run, action, connection, account, input, sameness, outside_key)
       values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [record, run, ACTION, n.connection, account, input,
        JSON.stringify([ACTION, account, input.order, input.cents]), newId('key')])
    await tx.query(`insert into outbox (run, kind) values ($1,'start')`, [run])
    await audit(tx, run, n.by, 'requested', { ...input, account, ...(n.rerunOf ? { rerun_of: n.rerunOf.run } : {}) })
    return run
  }

  const request = (by: string, connection: string, input: { order: string; cents: number }) =>
    inTransaction(pool, async (tx) => {
      await tx.query('select 1 from authority for share')
      return insertRun(tx, { by, connection, input })
    })

  const rerun = (by: string, run: string) => inTransaction(pool, async (tx) => {
    const a = await lockAction(tx, run)
    const settled = a.state !== 'ready' && a.state !== 'sending'
    if (!settled && !a.cancel_requested) throw new Refused(`${run} is still going. Cancel it first`)
    return insertRun(tx, { by, connection: a.connection, input: a.input, rerunOf: a })
  })

  const cancel = (by: string, run: string) => inTransaction(pool, async (tx) => {
    const a = await lockAction(tx, run)
    if (by !== a.requested_by && !await can(tx, by, 'action.settle')) throw new Refused(`${by} may not cancel ${run}`)
    if (a.state === 'happened' || a.state === 'did_not_happen') throw new Refused(`${run} has already finished`)
    if (a.cancel_requested) return
    await tx.query('update run set cancel_requested = true where id = $1', [run])
    await audit(tx, run, by, 'canceled', { while: a.state })
    if (a.state === 'ready') {
      await move(tx, a, 'did_not_happen', 'Canceled before it was sent')
      await wake(tx, run)
    }
  })

  const decideApproval = (by: string, run: string, approve: boolean) => inTransaction(pool, async (tx) => {
    const a = await lockAction(tx, run)
    const { rows } = await tx.query(
      `select id, grp, expires_at <= clock_timestamp() as late from approval
       where action_record=$1 and state='pending' for update`, [a.id])
    const pending = rows[0]
    if (!pending) throw new Refused(`${run} is not waiting for approval`)
    if (pending.late) throw new Refused('This request has expired')
    if (by === a.requested_by) throw new Refused('You cannot approve your own request')
    if (!await inGroup(tx, by, pending.grp)) throw new Refused(`${by} is not in ${pending.grp}`)
    await tx.query('update approval set state=$2, decided_by=$3 where id=$1',
      [pending.id, approve ? 'approved' : 'rejected', by])
    await tx.query('update action_record set waiting_on = null where id=$1', [a.id])
    await audit(tx, run, by, approve ? 'approved' : 'rejected', { approval: pending.id, ...a.input })
    await wake(tx, run)
  })

  const answerRepeat = (by: string, run: string, again: boolean) => inTransaction(pool, async (tx) => {
    const a = await lockAction(tx, run)
    if (by !== a.requested_by) throw new Refused(`Only ${a.requested_by} can answer this`)
    if (a.state !== 'ready' || a.waiting_on?.for !== 'repeat_decision') throw new Refused(`${run} has no such question`)
    if (again) {
      await tx.query('update action_record set repeat_ok = repeat_ok || $2::text[], waiting_on = null where id=$1', [a.id, a.waiting_on.records])
      await audit(tx, run, by, 'agreed_to_repeat', { records: a.waiting_on.records })
    } else {
      await move(tx, a, 'did_not_happen', 'It had already happened, and was not wanted twice', by)
    }
    await wake(tx, run)
  })

  const settle = (by: string, run: string, happened: boolean, evidence: string) => inTransaction(pool, async (tx) => {
    const a = await lockAction(tx, run)
    if (!await can(tx, by, 'action.settle')) throw new Refused(`${by} may not settle uncertain actions`)
    if (a.state !== 'unknown') throw new Refused(`${run} is not uncertain`)
    if (!evidence.trim()) throw new Refused('Say what you found in the shop')
    await tx.query('update action_record set settled_by=$2, evidence=$3 where id=$1', [a.id, by, evidence])
    await move(tx, a, happened ? 'happened' : 'did_not_happen', 'Settled by a person', by, { evidence })
  })

  /** Changes who may do what, or where a connection points. */
  const changeAuthority = (by: string, sql: string, values: unknown[] = []) => inTransaction(pool, async (tx) => {
    await tx.query('select 1 from authority for update')
    const { rowCount } = await tx.query(sql, values)
    if (!rowCount) throw new Refused('Nothing matched, so nothing changed')
    await tx.query('update authority set version = version + 1')
    await audit(tx, null, by, 'changed_authority', { sql, values })
  })

  // ---- deciding and sending ------------------------------------------------

  /** Reasons this may not go out right now, judged by today's access and today's connection. */
  async function problems(tx: Tx, a: Action): Promise<string[]> {
    const found: string[] = []
    if (!await can(tx, a.requested_by, ACTION)) found.push(`${a.requested_by} may no longer issue refunds`)
    const { rows } = await tx.query('select account from connection where name=$1', [a.connection])
    if (!rows[0]) found.push(`The connection ${a.connection} is gone`)
    else if (rows[0].account !== a.account) found.push(`${a.connection} now points to ${rows[0].account}, not ${a.account}`)
    return found
  }

  type ApprovalCheck = { ok: true; approval: string | null } | { ok: false; missing: string }
  async function approvalCheck(tx: Tx, a: Action): Promise<ApprovalCheck> {
    // Every policy that matches applies.
    const groups = (await tx.query('select distinct approver_group g from policy where $1 > over_cents order by g',
      [a.input.cents])).rows.map((r) => r.g as string)
    let last: string | null = null
    for (const group of groups) {
      const { rows } = await tx.query(
        `select ap.id from approval ap join person p on p.name = ap.decided_by
         join member m on m.person = p.name and m.grp = $2
         where ap.action_record = $1 and ap.state = 'approved' and p.active limit 1`, [a.id, group])
      if (!rows[0]) return { ok: false, missing: group }
      last = rows[0].id
    }
    return { ok: true, approval: last }
  }

  const decide = (run: string) => inTransaction(pool, async (tx): Promise<Decision> => {
    const a = await lockAction(tx, run)
    const done = (state: ActionState): Decision => ({ send: false, step: { done: true, state } })
    const stop = async (state: 'did_not_happen' | 'unknown', why: string) => (await move(tx, a, state, why), done(state))
    const wait = async (on: WaitingOn, wakeAt: number | null = null): Promise<Decision> => {
      if (JSON.stringify(on) !== JSON.stringify(a.waiting_on)) await audit(tx, a.run, 'platform', 'waiting', on)
      await tx.query('update action_record set waiting_on=$2 where id=$1', [a.id, on])
      return { send: false, step: { done: false, wakeAt } }
    }

    if (a.state !== 'ready' && a.state !== 'sending') return done(a.state)
    const wrong = await problems(tx, a)
    const approval = await approvalCheck(tx, a)

    // Already "sending" means an earlier attempt was cut off. It may or may not have reached the shop.
    if (a.state === 'sending') {
      const { rows } = await tx.query(
        `select remembered_for_ms is not null as repeatable,
                extract(epoch from clock_timestamp() - $2::timestamptz) * 1000 < remembered_for_ms as remembered
         from connection where name=$1`, [a.connection, a.first_sent_at])
      const why = a.cancel_requested ? 'It was canceled while being sent'
        : wrong.length ? wrong.join('. ')
        : !approval.ok ? `It now needs approval from ${approval.missing}`
        : !rows[0].repeatable ? 'This shop cannot tell a repeat from a new refund'
        : !rows[0].remembered ? 'The shop may have forgotten the first attempt'
        : a.attempts >= 5 ? 'The shop has not given a clear answer after 5 attempts'
        : null
      if (why) return stop('unknown', `It may have been sent, and was not sent again. ${why}`)
      await tx.query('update action_record set attempts = attempts + 1 where id=$1', [a.id])
      await audit(tx, a.run, 'platform', 'sending_again', { key: a.outside_key })
      return { send: true, action: a, first: false }
    }

    if (a.cancel_requested) return stop('did_not_happen', 'Canceled before it was sent')
    if (wrong.length) return stop('did_not_happen', wrong.join('. '))

    const blocker = (await tx.query(
      `select id from action_record where sameness=$1 and id<>$2 and state in ('sending','unknown')`,
      [a.sameness, a.id])).rows[0]
    if (blocker) {
      if (!a.held_by.includes(blocker.id)) {
        await tx.query('update action_record set held_by = array_append(held_by, $2) where id=$1', [a.id, blocker.id])
      }
      return wait({ for: 'earlier_attempt', record: blocker.id })
    }

    const repeats = (await tx.query(
      `select x.id from action_record x join run r on r.id = x.run
       where x.sameness=$1 and x.id<>$2 and x.state='happened' and not x.id = any($3)
         and (r.root = $4 or (x.settled_by is not null and x.id = any($5))) order by x.id`,
      [a.sameness, a.id, a.repeat_ok, a.root, a.held_by])).rows.map((r) => r.id as string)
    if (repeats.length) return wait({ for: 'repeat_decision', records: repeats })

    if (!approval.ok) {
      const { rows } = await tx.query(
        `update approval set state = case
             when state = 'pending' and expires_at <= clock_timestamp() then 'expired'
             when state = 'pending' and grp <> $2 then 'withdrawn' else state end
         where action_record=$1 returning id, grp, state, expires_at`, [a.id, approval.missing])
      if (rows.some((r) => r.state === 'rejected')) return stop('did_not_happen', 'The request was rejected')
      if (rows.some((r) => r.state === 'expired')) return stop('did_not_happen', 'Nobody approved it in time')
      let open = rows.find((r) => r.state === 'pending')
      if (!open) {
        open = (await tx.query(
          `insert into approval (id, action_record, grp, expires_at)
           values ($1,$2,$3, clock_timestamp() + $4 * interval '1 millisecond') returning id, grp, expires_at`,
          [newId('apr'), a.id, approval.missing, approvalTtlMs])).rows[0]
      }
      return wait({ for: 'approval', approval: open.id, group: open.grp }, open.expires_at.getTime() + 250)
    }

    const version = (await tx.query('select version from authority')).rows[0].version
    const checked = { access_version: version, approval: approval.approval, account: a.account }
    await tx.query(
      `update action_record set state='sending', waiting_on=null, attempts=1, checked=$2,
       first_sent_at=clock_timestamp() where id=$1`, [a.id, checked])
    await audit(tx, a.run, 'platform', 'sending', { key: a.outside_key, ...checked })
    await crashPoint('before_sending_saved')
    return { send: true, action: a, first: true }
  })

  type Answer = { kind: 'accepted'; id: string } | { kind: 'refused'; why: string } | { kind: 'unclear'; why: string }

  async function sendToShop(a: Action, first: boolean): Promise<Answer> {
    try {
      const res = await fetch(`${shopUrl}/${a.account}/refunds`, {
        method: 'POST', redirect: 'error',
        headers: { 'content-type': 'application/json', 'idempotency-key': a.outside_key },
        body: JSON.stringify(a.input), signal: AbortSignal.timeout(requestTimeoutMs),
      })
      const answer = await res.json() as { id?: string; error?: string }
      if (res.ok && answer.id) return { kind: 'accepted', id: answer.id }
      // A refusal settles the first attempt. On a repeat it says nothing about the attempt before it.
      if (first && res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 409 && res.status !== 429) {
        return { kind: 'refused', why: answer.error ?? `The shop answered ${res.status}` }
      }
      return { kind: 'unclear', why: `The shop answered ${res.status}` }
    } catch (error) {
      // We never connected, so nothing can have been sent. Only true of the first attempt.
      const code = ((error as Error).cause as { code?: string } | undefined)?.code
      if (first && (code === 'ECONNREFUSED' || code === 'ENOTFOUND')) return { kind: 'refused', why: 'The shop could not be reached' }
      return { kind: 'unclear', why: `No answer from the shop (${(error as Error).name})` }
    }
  }

  const saveAnswer = (run: string, answer: Answer) => inTransaction(pool, async (tx) => {
    const a = await lockAction(tx, run)
    if (a.state !== 'sending') throw new Error(`${run} changed from sending to ${a.state} during a request`)
    if (answer.kind === 'unclear') { await audit(tx, run, 'platform', 'unclear_answer', { why: answer.why }); return }
    if (answer.kind === 'accepted') await tx.query('update action_record set outside_id=$2 where id=$1', [a.id, answer.id])
    await move(tx, a, answer.kind === 'accepted' ? 'happened' : 'did_not_happen',
      answer.kind === 'accepted' ? null : answer.why, 'platform', answer.kind === 'accepted' ? { outside_id: answer.id } : {})
  })

  /**
   * Moves one refund as far as it can go now. Safe to call again after a crash at any point,
   * because it always starts from what was saved. Must not run twice at once for the same run;
   * the server guarantees that by being the only one.
   */
  async function advance(run: string): Promise<Step> {
    for (;;) {
      const decision = await decide(run)
      if (!decision.send) return decision.step
      await crashPoint('before_request')
      const answer = await sendToShop(decision.action, decision.first)
      await crashPoint('before_outcome_saved')
      await saveAnswer(run, answer)
      await crashPoint('after_outcome_saved')
      if (answer.kind === 'unclear') await new Promise((r) => setTimeout(r, 200))
    }
  }

  // ---- looking -------------------------------------------------------------

  const select = `select a.*, r.root, r.rerun_of, r.requested_by, r.cancel_requested
                  from action_record a join run r on r.id = a.run`
  const get = async (run: string): Promise<Action & { status: RunStatus }> => {
    const { rows } = await pool.query(`${select} where a.run=$1`, [run])
    if (!rows[0]) throw new Refused(`There is no run ${run}`)
    return { ...rows[0], status: statusOf(rows[0]) }
  }
  const list = async (): Promise<(Action & { status: RunStatus })[]> =>
    (await pool.query(`${select} order by r.created_at`)).rows.map((a) => ({ ...a, status: statusOf(a) }))
  const history = async (run: string) =>
    (await pool.query('select at, who, what, detail from audit_event where run=$1 order by id', [run])).rows as
      { at: Date; who: string; what: string; detail: Record<string, unknown> }[]

  return { request, rerun, cancel, decideApproval, answerRepeat, settle, changeAuthority, advance, get, list, history }
}
export type Kernel = ReturnType<typeof createKernel>
