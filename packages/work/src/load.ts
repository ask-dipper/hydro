import { isDeepStrictEqual } from 'node:util'
import {
  attribution,
  audit,
  currentWorkspace,
  delegate,
  mayCall,
  Refusal,
  requireAccess,
  transaction,
  type Pool,
  type Tx,
  type Workspace,
} from '@dipper/kernel'
import { PublicationError, publish, type Order } from '@dipper/publication'
import { orderStream } from '@dipper/connectors'
import { ask, gate, isActive } from './gates.ts'
import { findBuild, resolvePipeline, type Build } from './build.ts'
import { buildAccess, window, type Source, type Sources } from './pipeline.ts'

interface Read {
  build: Build
  attempt: number
  source: Source
  start: string
  end: string
}
type Progress = { done: true } | { done: false; wakeAt: number }
const terminal = (build: Build) => ['canceled', 'failed', 'succeeded'].includes(build.state)

async function authorize(tx: Tx, workspace: Workspace, b: Build, sources: Sources) {
  if (b.canceled || b.authority_lost || b.access_ended || !(await isActive(tx, b.owner)))
    throw new Refusal('forbidden')
  const { intent, plan } = b
  if (b.agent) {
    const actor = await delegate(tx, workspace, {
      person: b.owner,
      agent: b.agent,
      grant: b.agent_grant,
    })
    requireAccess(mayCall(actor, 'dataset.build', intent.function))
  }
  const groups = buildAccess(
    workspace,
    b.owner,
    intent.function,
    intent.connection,
    'dataset/' + plan.dataset,
  )
  const work = resolvePipeline(workspace, intent.function, sources)
  if (
    work.link !== intent.connection ||
    work.contract.producer !== plan.producer ||
    work.contract.account !== plan.account
  )
    throw new Refusal('stale')
  const { start, end } = window(plan, plan.timezone)
  return {
    source: work.source,
    start,
    end,
    decision: await gate(tx, workspace, b, groups, [], false),
  }
}

function record(tx: Tx, b: Build, trace: string, revision: string, outcome: string) {
  return audit(
    tx,
    {
      ...attribution(b.owner, b.agent, b.agent_grant),
      trace,
      revision,
      operation: 'dataset.build',
      target: 'dataset/' + b.plan.dataset,
      run: b.id,
    },
    outcome,
  )
}

async function finish(
  tx: Tx,
  b: Build,
  trace: string,
  revision: string,
  reason: string,
  publication?: string,
): Promise<Progress> {
  const state = publication ? 'succeeded' : b.canceled ? 'canceled' : 'failed'
  const outcome = b.canceled ? 'canceled' : reason
  await tx.query("update decision set state='withdrawn' where run=$1 and state='pending'", [b.id])
  await tx.query(
    'update dataset_build set publication=$2,finished_at=clock_timestamp() where run=$1',
    [b.id, publication ?? null],
  )
  await tx.query('update run set state=$2,reason=$3 where id=$1', [b.id, state, outcome])
  await record(tx, b, trace, revision, outcome)
  return { done: true }
}

export async function reserveBuild(
  tx: Tx,
  workspace: Workspace,
  id: string,
  trace: string,
  sources: Sources,
): Promise<Progress | Read> {
  const b = await findBuild(tx, id, true)
  if (!b) throw new Error('Missing run')
  if (terminal(b)) return { done: true }
  const { revision } = workspace
  const stop = (reason: string) => finish(tx, b, trace, revision, reason)
  let authority
  try {
    authority = await authorize(tx, workspace, b, sources)
  } catch (error) {
    if (error instanceof Refusal) return stop(error.code)
    throw error
  }
  const { decision, source, start, end } = authority
  switch (decision.kind) {
    case 'stop':
      return stop(decision.reason)
    case 'wait':
      return { done: false, wakeAt: decision.decision.expires }
    case 'ask': {
      const { wakeAt } = await ask(tx, b, revision, decision)
      await tx.query("update run set state='waiting',reason=$2 where id=$1", [
        id,
        decision.question.kind,
      ])
      await record(tx, b, trace, revision, 'pending')
      return { done: false, wakeAt }
    }
    case 'send':
      break
  }
  // A restart can interrupt a read. No checkpoint can move until the entire
  // range and run commit together. Bound crashes, don't spin on bad data.
  if (b.attempts >= 3) return stop('interrupted')
  await tx.query("update run set state='running',reason=null where id=$1", [id])
  await tx.query('update dataset_build set attempts=attempts+1 where run=$1', [id])
  await record(tx, b, trace, revision, 'reading')
  return { build: b, attempt: b.attempts + 1, source, start, end }
}

async function read(
  work: Read,
  recheck: () => Promise<void>,
): Promise<{ orders: Order[] } | { error: string }> {
  const { source, build, start, end } = work
  const shopMatches = (shop: { development: boolean; currency: string; timezone: string }) =>
    shop.development &&
    shop.currency === build.plan.currency &&
    shop.timezone === build.plan.timezone
  try {
    const shop = await source.reader.identity()
    if (!shopMatches(shop)) return { error: 'wrong_source' }
    const readWindow = () =>
      source.reader.orders({ from: start, until: end, maxOrders: 1000, beforePage: recheck })
    const first = await readWindow()
    if (!shopMatches(first.shop)) return { error: 'wrong_source' }
    // A moving source can change while a cursor is open. Compare two full
    // passes, including timestamps and IDs. This is not snapshot isolation.
    const second = await readWindow()
    if (!isDeepStrictEqual(first, second)) return { error: 'source_changed' }
    return { orders: first.orders }
  } catch (error) {
    if (error instanceof Refusal) return { error: error.code }
    const failure = orderStream.failure(error)
    if (failure) return { error: 'source_' + failure }
    // The page guard consults our own database. A disconnect there is
    // retriable, not an upstream error or evidence of a failed check.
    throw error
  }
}

export async function load(pool: Pool, work: Read, trace: string, sources: Sources) {
  const { build, attempt } = work
  const recheck = async (tx: Tx, workspace: Workspace, b: Build) => {
    if (b.state !== 'running' || b.attempts !== attempt) throw new Refusal('stale')
    const auth = await authorize(tx, workspace, b, sources)
    if (auth.decision.kind !== 'send') throw new Refusal('blocked')
  }
  const observedAt = new Date().toISOString()
  const result = await read(work, () =>
    transaction(pool, async (tx) => {
      const workspace = await currentWorkspace(tx)
      const current = await findBuild(tx, build.id, true)
      if (!current) throw new Refusal('stale')
      await recheck(tx, workspace, current)
    }),
  )
  return transaction(pool, async (tx) => {
    const workspace = await currentWorkspace(tx)
    const b = await findBuild(tx, build.id, true)
    if (!b) throw new Error('Missing build')
    if (terminal(b) || b.attempts !== attempt) return 'superseded'
    const stop = async (reason: string) => {
      await finish(tx, b, trace, workspace.revision, reason)
      return b.canceled ? 'canceled' : reason
    }
    try {
      await recheck(tx, workspace, b)
    } catch (error) {
      if (error instanceof Refusal) return stop(error.code)
      throw error
    }
    if ('error' in result) return stop(result.error)
    await tx.query('savepoint publish_rows')
    try {
      const publication = await publish(tx, b.plan, {
        run: b.id,
        revision: b.revision,
        observedAt,
        rows: result.orders,
      })
      await finish(tx, b, trace, workspace.revision, 'published', publication.id)
      return 'published'
    } catch (error) {
      if (!(error instanceof PublicationError) || error.code === 'unavailable') throw error
      await tx.query('rollback to savepoint publish_rows')
      return stop('check_' + error.code)
    }
  })
}
