import {
  audit,
  currentWorkspace,
  object,
  Refusal,
  rows,
  transaction,
  uuid,
  Workspace,
  type Pool,
  type Snapshot,
  type Tx,
} from '@dipper/kernel'
import { authorizePublication, findDraft, type Draft } from './changes.ts'
import { publishRoutines } from './routine.ts'
import { checkContracts } from './definition.ts'
import { recheckGrants } from './suspend.ts'

type WriteVersion = (
  base: string,
  definitions: Snapshot['definitions'],
  publication: { change: string; person: string; at: Date },
) => Promise<string>

async function record(tx: Tx, draft: Draft, outcome: string) {
  if (!draft.authorization || !draft.publisher) throw new Error('Missing authorization')
  await audit(
    tx,
    {
      trace: draft.authorization,
      actor: 'person/' + draft.publisher,
      operation: 'change.activate',
      target: 'change/' + draft.change,
      revision: draft.base,
      run: null,
    },
    outcome,
  )
}

async function failed(tx: Tx, draft: Draft, reason: string) {
  await tx.query('update proposal set state=$2,problem=$3 where id=$1', [
    draft.change,
    reason === 'stale' ? 'stale' : 'draft',
    reason,
  ])
  await record(tx, draft, reason)
}

const job = object({ id: uuid })
async function nextJob(tx: Tx) {
  const [item] = await rows(
    tx,
    job,
    `select id from proposal where state='publishing'
    order by authorized_at,id limit 1`,
  )
  if (!item) return
  const workspace = await currentWorkspace(tx)
  const draft = await findDraft(tx, item.id, true)
  if (draft.state !== 'publishing') return
  if (!draft.publisher || !draft.authorized_at) throw new Error('Missing publisher')
  try {
    const next = await authorizePublication(tx, workspace, draft.publisher, draft)
    return {
      draft,
      next,
      publication: {
        person: draft.publisher,
        change: draft.change,
        at: new Date(draft.authorized_at),
      },
    }
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    await failed(tx, draft, error.code)
    return
  }
}

// Only the final SQL commit switches the active version. Repeating Git after
// a crash writes the same immutable version. It never changes the active branch.
export async function publishNext(
  pool: Pool,
  write: WriteVersion,
  onActivation: (tx: Tx) => Promise<void>,
) {
  const job = await transaction(pool, nextJob)
  if (!job) return false
  const { draft, next, publication } = job
  const revision = await write(next.revision, next.definitions, publication).catch(() => null)
  await transaction(pool, async (tx) => {
    const old = await currentWorkspace(tx, true)
    const current = await findDraft(tx, draft.change, true)
    if (current.state !== 'publishing' || current.authorization !== draft.authorization) return
    if (!revision) return failed(tx, current, 'version_unavailable')
    try {
      await authorizePublication(tx, old, publication.person, current)
    } catch (error) {
      if (!(error instanceof Refusal)) throw error
      return failed(tx, current, error.code)
    }
    await checkContracts(tx, next, true)
    if (!current.authorization) throw new Error('Missing publication trace')
    await publishRoutines(tx, old, { ...next, revision }, publication.person, current.authorization)
    // A later revert to the old spelling, account or agent must not revive
    // an "always allow" decision. End these in the activation transaction.
    await tx.query(
      `update allowance set revoked_at=clock_timestamp() where revoked_at is null
      and (('agent/'||agent)=any($1) or connection=any($1))`,
      [current.edits.map((e) => e.target)],
    )
    await tx.query('update workspace set revision=$1,definitions=$2', [
      revision,
      JSON.stringify(next.definitions),
    ])
    await recheckGrants(tx, new Workspace({ ...next, revision }))
    await onActivation(tx)
    await tx.query("update proposal set state='published',revision=$2 where id=$1", [
      draft.change,
      revision,
    ])
    await tx.query("update proposal set state='stale' where state='draft' and base=$1", [
      draft.base,
    ])
    // Policy and membership changes can reroute an old question, or stop work.
    await tx.query("insert into outbox(run,kind) select id,'wake' from run where state='waiting'")
    await record(tx, current, 'published')
  })
  return true
}
