import { randomUUID } from 'node:crypto'
import type { Identity } from '@dipper/identity'
import {
  audit,
  checked,
  name,
  object,
  transaction,
  Type,
  Workspace,
  type Pool,
} from '@dipper/kernel'
import { installRoutines } from '@dipper/work'
import { keep, load } from './version.ts'

const accounts = Type.Array(
  object({
    name,
    email: Type.String({ maxLength: 256 }),
    password: Type.String({ minLength: 8, maxLength: 128 }),
  }),
  { minItems: 1, maxItems: 250 },
)

// Host-only, with no public sign-up endpoint. If installation was interrupted after
// creating a credential, require its password before binding it to a workspace person.
// Trying to create it first means a new password is hashed only once.
async function enroll(ids: Identity, email: string, password: string) {
  try {
    return await ids.provision(email, password)
  } catch (error) {
    const session = await ids.login(email, password)
    if (!session) throw error
    try {
      const current = await ids.resolve(session)
      if (!current) throw new Error('Session expired', { cause: error })
      return current.userId
    } finally {
      await ids.logout(session)
    }
  }
}

export async function install(pool: Pool, ids: Identity, repo: string, raw: unknown) {
  const snapshot = await load(repo)
  const workspace = new Workspace(snapshot)
  const people = checked(accounts, raw)
  if (!people.some((p) => workspace.inGroup(p.name, 'group/admins')))
    throw new Error('No administrator')
  if (
    new Set(people.map((p) => p.name)).size !== people.length ||
    new Set(people.map((p) => p.email.trim().toLowerCase())).size !== people.length
  )
    throw new Error('Duplicate person')
  await transaction(pool, async (tx) => {
    await tx.query('insert into workspace(revision,definitions) values ($1,$2)', [
      snapshot.revision,
      JSON.stringify(snapshot.definitions),
    ])
    await installRoutines(tx, workspace)
    for (const { name, email, password } of people) {
      const id = await enroll(ids, email, password)
      await tx.query('insert into person(name,identity_id) values ($1,$2)', [name, id])
    }
    // Installation pins the base too. A later rewrite of the user's branch
    // must not make an active version eligible for garbage collection.
    await keep(repo, snapshot.revision)
    await audit(
      tx,
      {
        trace: randomUUID(),
        actor: 'host',
        operation: 'workspace.install',
        target: 'workspace',
        revision: snapshot.revision,
        run: null,
      },
      'ok',
    )
  })
  return { revision: snapshot.revision, people: people.length }
}
