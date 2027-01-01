import { isDeepStrictEqual } from 'node:util'
import { object, rows, Type, type Snapshot, type Tx } from '@dipper/kernel'
import type { Recovery } from '@dipper/work'
import { load, pinned } from './version.ts'

// Verify the active definition and every action revision, including code
// that changed while a pending run was waiting. Never consult the checkout.
export async function verifyRecovery(
  tx: Tx,
  repository: string | undefined,
  current: Snapshot,
  job: Recovery,
) {
  if (!repository || job.revision !== current.revision)
    throw new Error('Missing recovery workspace')
  const versions = await rows(
    tx,
    object({ revision: Type.String() }),
    `select distinct r.work_revision as revision from run r join action_record a on a.run=r.id`,
  )
  for (const revision of new Set([current.revision, ...versions.map((v) => v.revision)])) {
    if (!(await pinned(repository, revision))) throw new Error('Missing recovery version')
  }
  const restored = await load(repository, current.revision)
  const definitions = (s: Snapshot) => new Map(s.definitions.map((d) => [d.kind + '/' + d.name, d]))
  if (!isDeepStrictEqual(definitions(restored), definitions(current)))
    throw new Error('Workspace does not match')
  for (const { revision } of versions)
    if (revision !== current.revision) await load(repository, revision)
}
