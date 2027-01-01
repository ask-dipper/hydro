// Backs up a disposable installation, sends one payment after the backup, then restores into an
// offline copy and shows how an operator finds the payment that the copy has forgotten. Run it by
// hand: it needs Docker and Git. It is not part of `pnpm check`. It does not prove recovery mode,
// which has its own exercise: pnpm demo:restore.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { load } from '../packages/server/src/version.ts'
import { publish } from '../test/support/changes.ts'
import { field, fixture, id, until } from '../test/support/flow.ts'
import {
  backup,
  checkFiles,
  checkGit,
  checkRows,
  disposable,
  offlinePostgres,
  readContents,
  readState,
  reconcile,
  removed,
  restoreGit,
  type Problem,
} from '../test/support/restore.ts'
import { request, workspace } from '../test/support/workspace.ts'

const run = promisify(execFile)
const say = (...parts: unknown[]) => console.log(...parts)
const timings: Record<string, string> = {}
async function timed<T>(name: string, work: () => Promise<T>): Promise<T> {
  const start = performance.now()
  const value = await work()
  timings[name] = `${((performance.now() - start) / 1000).toFixed(2)}s`
  return value
}
/** A deliberate fault must be found, and must not be mistaken for a different one. */
function caught(fault: string, problems: Problem[], expected: Problem['code'][]) {
  assert.deepEqual(
    problems.map((p) => p.code),
    expected,
    fault,
  )
  say(`  ${fault}: ${expected.join(', ')}`)
}
/** Copies a file and flips one bit in the middle. */
async function damaged(path: string) {
  const bytes = await readFile(path)
  const middle = bytes.length >> 1
  bytes.writeUInt8(bytes.readUInt8(middle) ^ 1, middle)
  const copy = path + '.damaged'
  await writeFile(copy, bytes, { mode: 0o600 })
  return copy
}
const orderLimit = (snapshot: Awaited<ReturnType<typeof load>>) => {
  const work = snapshot.definitions.find((d) => d.kind === 'function' && d.name === 'refund_order')
  return field(field(field(field(work, 'input'), 'properties'), 'amount_cents'), 'maximum')
}

let directory = ''
let container = ''
await disposable(async (stack, signal) => {
  const home = await mkdtemp(join(tmpdir(), 'dipper-restore-'))
  directory = home
  stack.defer(() => rm(home, { recursive: true, force: true }))
  signal.throwIfAborted()

  const f = await fixture()
  stack.defer(f.close)
  signal.throwIfAborted()
  const { app, receiver } = f
  const effects = () => receiver.accepted.map(({ key, id }) => ({ key, id }))

  // A request waits on the first version while a second version becomes active.
  const refund = id(await f.get('maya', 'run.start', request(), 'restore-proof'))
  const item = await f.pending(refund)
  const decision = id(field(item, 'request'), 'id')
  await f.login('admin')
  const next = workspace().refund_order
  next.input.properties.amount_cents.maximum = 200_000
  const active = await publish(f, { put: [next] })
  assert.notEqual(active, f.revision)
  assert.partialDeepStrictEqual(await f.show(refund), {
    state: 'waiting',
    attempts: 0,
    revision: f.revision,
  })
  assert.equal(receiver.attempts.length, 0)
  say('Run', refund, 'waits for approval on', f.revision)
  say('A later published change is active:', active)

  // Back up while the service runs.
  const saved = await timed('back up', () => backup({ pool: app.pool, repo: app.repo }, directory))
  const { manifest } = saved
  assert.deepEqual(await checkFiles(saved), [])
  assert.deepEqual(new Set(manifest.pins), new Set([f.revision, active]))
  const schemas = new Set(Object.keys(manifest.contents).map((name) => name.split('.', 1).join()))
  assert.ok(schemas.has('public') && schemas.has('dbos'))
  say(
    `Backed up ${Object.keys(manifest.contents).length} tables in ${[...schemas].join(', ')} and`,
    `${manifest.refs.length} Git refs. Recovery point ${manifest.at.toISOString()}.`,
  )

  // The loss window: approved and sent after the backup.
  signal.throwIfAborted()
  await f.decide(item)
  const done = await f.wait(refund, 'succeeded')
  assert.equal(receiver.accepted.length, 1)
  assert.equal(receiver.attempts.length, 1)
  const [payment] = effects()
  assert.ok(payment)
  assert.partialDeepStrictEqual(done, { action: 'happened', attempts: 1, outside_id: payment.id })
  say('After the backup, Sam approved it and the shop accepted one payment.')

  await app.stop()
  await assert.rejects(fetch(app.url), 'The original server still answers')
  await until(
    async () => {
      const sessions = await app.pool.query<{ left: number }>(
        `select count(*)::int as left from pg_stat_activity
        where datname=current_database() and pid<>pg_backend_pid()`,
      )
      return sessions.rows[0]?.left
    },
    (left) => left === 0,
  )
  const stoppedAt = new Date()
  say('Original service exited, refuses connections and holds no database session.')

  // Restore without starting Dipper on the copy or giving it any credential.
  const recovery = performance.now()
  assert.deepEqual(await checkFiles(saved), [])
  signal.throwIfAborted()
  const copy = await timed('start an empty offline database', offlinePostgres)
  stack.defer(copy.close)
  signal.throwIfAborted()
  container = copy.name
  await timed('restore the database', () => copy.restore(saved))
  const repo = join(directory, 'workspace.git')
  await timed('restore Git', () => restoreGit(saved.files.git, repo))

  const restored = await timed('verify the copy', async () => {
    assert.deepEqual(checkRows(manifest.contents, await readContents(copy.read)), [])
    assert.deepEqual(await checkGit(repo, manifest), [])
    const state = await readState(copy.read)
    assert.deepEqual(state, manifest.state)
    return state
  })
  timings['total to a verified offline copy'] =
    `${((performance.now() - recovery) / 1000).toFixed(2)}s`

  // Both versions come from the restored Git alone, through the platform's own reader.
  const pinned = await load(repo, f.revision)
  const current = await load(repo, active)
  assert.equal(orderLimit(pinned), 100_000)
  assert.equal(orderLimit(current), 200_000)
  assert.deepEqual(new Set(restored.definitions), new Set(current.definitions))
  assert.equal(restored.active, active)
  say('Every table matches the recovery point. Both workspace versions load from restored Git.')

  assert.equal(restored.settlements, 0)
  assert.partialDeepStrictEqual(restored.runs, [
    {
      run: refund,
      state: 'waiting',
      revision: f.revision,
      workflow: 'PENDING',
      action: 'ready',
      attempts: 0,
      key: payment.key,
      decisions: [{ id: decision, state: 'pending', responder: null }],
    },
  ])
  assert.equal(restored.runs.length, 1)
  say('In the copy the same request still waits. Its approval and payment are absent.')

  signal.throwIfAborted()
  const findings = reconcile(effects(), restored)
  assert.deepEqual(findings, [{ ...payment, finding: 'missing_send', run: refund }])
  say('Loss window:', manifest.at.toISOString(), 'to', stoppedAt.toISOString())
  say('Shop records against the copy:', JSON.stringify(findings))
  say('The shop already accepted this refund. Never approve it again from a restored copy.')
  say(
    'Keep this copy offline. Run pnpm demo:restore separately to exercise quarantine and settlement.',
  )

  say('Deliberate faults, each found by its own check:')
  caught(
    'one changed bit in the database backup',
    await checkFiles({
      ...saved,
      files: { ...saved.files, database: await damaged(saved.files.database) },
    }),
    ['database_backup_changed'],
  )
  caught(
    'one changed bit in the Git backup',
    await checkFiles({ ...saved, files: { ...saved.files, git: await damaged(saved.files.git) } }),
    ['git_backup_changed'],
  )
  const changed = await readContents(
    copy.readChanged(`update decision set state='withdrawn' where id='${decision}'`),
  )
  const differences = checkRows(manifest.contents, changed)
  caught('one changed decision in the copy', differences, ['rows_differ'])
  assert.deepEqual(differences[0]?.detail, ['public.decision'])
  const checkout = join(directory, 'branches.git')
  await run('git', ['clone', '--quiet', '--bare', app.repo, checkout], { timeout: 60000 })
  const lost = await checkGit(checkout, manifest)
  caught('a Git copy with branches only', lost, ['refs_differ', 'pinned_version_missing'])

  // Add a branch with a missing object to a second disposable restore.
  // No source, backup or verified copy is modified.
  const faulty = join(directory, 'broken.git')
  await restoreGit(saved.files.git, faulty)
  await writeFile(
    join(faulty, 'refs', 'heads', 'no-such-object'),
    '1'.repeat(active.length) + '\n',
    { flag: 'wx' },
  )
  const problems = await checkGit(faulty, manifest)
  assert.ok(problems.some(({ code }) => code === 'git_damaged'))
  say('  a Git ref with a missing object: git_damaged')

  // Checked last, so it covers everything above.
  assert.deepEqual(await copy.isolation(), {
    container: { network: 'none', ports: {} },
    routes: 0,
    sessions: 0,
    logins: 0,
  })
  assert.deepEqual(checkRows(manifest.contents, await readContents(copy.read)), [])
  assert.equal(receiver.attempts.length, 1)
  assert.equal(receiver.accepted.length, 1)
  say('No network, non-superuser login or other session. Copy unchanged. Shop count: one.')
  say('Timings:', timings)
})
await assert.rejects(stat(directory), { code: 'ENOENT' })
assert.ok(await removed(container))
say('Removed the backup, the copy and the original.')
say('Not proven: recovery mode, resuming work, fencing a live writer, real backup storage or keys.')
