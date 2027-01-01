import { randomUUID } from 'node:crypto'
import { endSessions } from '@dipper/identity'
import {
  activeAdmins,
  audit,
  checked,
  currentWorkspace,
  name,
  object,
  one,
  rows,
  transaction,
  Type,
  uuid,
  type Pool,
  type Tx,
  type Workspace,
} from '@dipper/kernel'
import { closeRestricted } from '@dipper/conversation'
import { definitions, suspendWork } from '@dipper/work'
import { commitVersion } from './version.ts'

const membership = Type.Object({ members: Type.Array(Type.String()) })
const localIdentity = object({ identity_id: Type.String() })
const shape = object({
  id: uuid,
  previous: name,
  replacement: name,
  base: Type.String(),
  requested: Type.Integer(),
})
const selection = `select id,previous,replacement,base,
  floor(extract(epoch from requested_at)*1000)::float8 as requested
  from administrator_recovery where revision is null`

async function validate(tx: Tx, old: Workspace, previous: string, replacement: string) {
  const admins = await activeAdmins(tx, old)
  if (admins.length !== 1 || admins[0] !== previous || replacement === previous)
    throw new Error('Not replacing the sole active administrator')
  const member = (person: string) =>
    one(tx, localIdentity, 'select identity_id from person where name=$1 and active', [person])
  return { former: await member(previous), successor: await member(replacement) }
}

// Host only. The server advisory lock is held before this runs. Store the exact
// request first: a failure while writing Git must not reopen compromised access.
export async function recover(
  pool: Pool,
  repo: string | undefined,
  request?: { previous: string; replacement: string },
) {
  const plan = await transaction(pool, async (tx) => {
    const [pending] = await rows(tx, shape, selection)
    if (!pending && !request) return
    if (!repo) throw new Error('Recovery requires the workspace repository')
    const old = await currentWorkspace(tx, true)
    let job = pending
    if (request) {
      const previous = checked(name, request.previous),
        replacement = checked(name, request.replacement)
      if (job && (previous !== job.previous || replacement !== job.replacement))
        throw new Error('Another replacement is pending')
      if (!job) {
        await validate(tx, old, previous, replacement)
        const id = randomUUID()
        await tx.query(
          'insert into administrator_recovery(id,previous,replacement,base) values($1,$2,$3,$4)',
          [id, previous, replacement, old.revision],
        )
        await audit(
          tx,
          {
            trace: id,
            actor: 'host',
            operation: 'person.recover',
            target: 'person/' + previous,
            revision: old.revision,
            run: null,
          },
          'requested',
        )
        job = await one(tx, shape, selection)
      }
    }
    if (!job || old.revision !== job.base) throw new Error('Recovery must match the active version')
    const { previous, replacement } = job
    await validate(tx, old, previous, replacement)
    const admins = old.get('group/admins', membership)
    if (!admins) throw new Error('Administrator group missing')
    const members = admins.members.filter((m) => m !== 'person/' + previous)
    members.push('person/' + replacement)
    const next = definitions({
      revision: job.base,
      definitions: old.snapshot.definitions.map((d) =>
        d.kind === 'group' && d.name === 'admins' ? { ...d, members } : d,
      ),
    })
    return { job, next, repo }
  })
  if (!plan) return
  const { job, next } = plan
  const { previous, replacement, base, id } = job
  const revision = await commitVersion(plan.repo, base, next.definitions, {
    change: id,
    person: 'host',
    at: new Date(job.requested),
  })
  await transaction(pool, async (tx) => {
    const old = await currentWorkspace(tx, true)
    const pending = await one(tx, shape, selection + ' for update')
    if (old.revision !== base || pending.id !== id) throw new Error('Recovery changed')
    const { former, successor } = await validate(tx, old, previous, replacement)
    // A pre-existing CLI profile of the replacement must not silently become
    // an administrator session. Both people have to sign in afresh.
    await endSessions(tx, former.identity_id)
    await endSessions(tx, successor.identity_id)
    await tx.query(
      'update allowance set revoked_at=clock_timestamp() where owner=$1 and revoked_at is null',
      [replacement],
    )
    await tx.query(
      'update agent_grant set revoked_at=clock_timestamp() where person=$1 and revoked_at is null',
      [replacement],
    )
    await tx.query('update person set active=false where name=$1', [previous])
    await suspendWork(tx, previous)
    await tx.query('update workspace set revision=$1,definitions=$2', [
      revision,
      JSON.stringify(next.definitions),
    ])
    await closeRestricted(tx)
    await tx.query("update proposal set state='stale' where state in ('draft','publishing')")
    await tx.query("insert into outbox(run,kind) select id,'wake' from run where state='waiting'")
    await tx.query('update administrator_recovery set revision=$2 where id=$1', [id, revision])
    await audit(
      tx,
      {
        trace: id,
        actor: 'host',
        operation: 'person.recover',
        target: 'person/' + replacement,
        revision,
        run: null,
      },
      'replaced',
    )
  })
  return { previous, replacement, revision }
}
