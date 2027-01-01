// Backs up a disposable installation and restores it into an offline copy, for the restore proof.
// Not a backup engine: nothing is encrypted, scheduled, kept or sent anywhere.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { open, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual, promisify } from 'node:util'
import type { Pool } from 'pg'
import { checked, Type, type Static } from '../../packages/kernel/src/index.ts'
import { image, script } from './postgres.ts'

const run = promisify(execFile)
const limit = 60_000

/** Runs one read-only query that returns a single JSON value. */
type Read = (sql: string) => Promise<unknown>

const tables = Type.Array(Type.String())
const contents = Type.Record(
  Type.String(),
  Type.Object({ rows: Type.Integer(), digest: Type.String() }),
)
type Contents = Static<typeof contents>

const state = Type.Object({
  active: Type.String(),
  definitions: Type.Array(Type.Unknown()),
  settlements: Type.Integer(),
  runs: Type.Array(
    Type.Object({
      run: Type.String(),
      state: Type.String(),
      revision: Type.String(),
      workflow: Type.Union([Type.String(), Type.Null()]),
      action: Type.Union([Type.String(), Type.Null()]),
      attempts: Type.Union([Type.Integer(), Type.Null()]),
      key: Type.Union([Type.String(), Type.Null()]),
      outside: Type.Union([Type.String(), Type.Null()]),
      decisions: Type.Array(
        Type.Object({
          id: Type.String(),
          state: Type.String(),
          responder: Type.Union([Type.String(), Type.Null()]),
        }),
      ),
    }),
  ),
})
export type State = Static<typeof state>

/** What the operator needs to know about the work in a database. */
export const readState = async (read: Read) =>
  checked(
    state,
    await read(`select json_build_object(
      'active',(select revision from workspace),
      'definitions',(select definitions from workspace),
      'settlements',(select count(*) from settlement),
      'runs',(select coalesce(json_agg(json_build_object(
        'run',r.id,'state',r.state,'revision',r.work_revision,
        'workflow',(select status from dbos.workflow_status where workflow_uuid='run-'||r.id),
        'action',a.state,'attempts',a.attempts,'key',a.outside_key,'outside',a.outside_id,
        'decisions',(select coalesce(json_agg(json_build_object(
          'id',d.id,'state',d.state,'responder',d.responder) order by d.created_at),'[]')
          from decision d where d.run=r.id)) order by r.created_at),'[]')
        from run r left join action_record a on a.run=r.id)) as result`),
  )

/** Counts and fingerprints every row of every table, whichever schema it is in. */
export async function readContents(read: Read): Promise<Contents> {
  const names = checked(
    tables,
    await read(`select json_agg(format('%I.%I',n.nspname,c.relname) order by n.nspname,c.relname)
      as result from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where c.relkind='r' and n.nspname<>'information_schema' and n.nspname !~ '^pg_'`),
  )
  const each = names.map(
    (name) => `select '${name.replaceAll("'", "''")}' as name,(select json_build_object(
      'rows',count(*),'digest',md5(coalesce(string_agg(entry::text,E'\\n'
      order by entry::text collate "C"),''))) from ${name} entry) as value`,
  )
  return checked(
    contents,
    await read(`select json_object_agg(name,value) as result from (${each.join(' union all ')}) s`),
  )
}

/** Every workspace version that any saved row refers to, found by column so new tables count. */
async function readPins(read: Read) {
  const columns = checked(
    tables,
    await read(`select json_agg(format('select %I as pin from %I.%I',a.attname,n.nspname,c.relname))
      as result from pg_attribute a join pg_class c on c.oid=a.attrelid
      join pg_namespace n on n.oid=c.relnamespace
      where c.relkind='r' and n.nspname='public' and a.attnum>0 and not a.attisdropped
        and a.attname ~ '(^|_)(revision|base)$' and a.atttypid='text'::regtype`),
  )
  return checked(
    tables,
    await read(`select coalesce(json_agg(distinct pin),'[]') as result
      from (${columns.join(' union all ')}) s where pin is not null`),
  )
}

const git = async (args: string[], cwd?: string) =>
  (
    await run('git', args, {
      ...(cwd !== undefined && { cwd }),
      timeout: limit,
      env: {
        PATH: process.env['PATH'],
        LC_ALL: 'C',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_ALLOW_PROTOCOL: 'file',
        GIT_TERMINAL_PROMPT: '0',
      },
    })
  ).stdout.trim()

const readRefs = async (repo: string) => {
  const list = await git(['for-each-ref', '--format=%(refname) %(objectname)'], repo)
  return list === '' ? [] : list.split('\n')
}

const digest = async (file: string) =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex')

/** Runs a command between two files, so the backup never passes through a shell or a log. */
async function pipe(args: string[], files: { from?: string; to?: string }) {
  await using stack = new AsyncDisposableStack()
  const file = async (path: string | undefined, flags: string) => {
    if (path === undefined) return 'ignore' as const
    const handle = await open(path, flags, 0o600)
    stack.defer(() => handle.close())
    return handle.fd
  }
  const child = spawn('docker', args, {
    stdio: [await file(files.from, 'r'), await file(files.to, 'wx'), 'pipe'],
    timeout: limit,
  })
  const [problem] = await Promise.all([
    child.stderr === null ? '' : text(child.stderr),
    once(child, 'close'),
  ])
  if (child.exitCode !== 0) throw new Error(`docker ${args[0]} failed. ${problem.slice(-2000)}`)
}

/** The container behind a test database. Its port on this machine belongs to one container. */
async function containerOf(port: string) {
  const { stdout } = await run(
    'docker',
    [
      ...['ps', '--filter', 'name=^dipper-test-postgres-'],
      ...['--filter', `publish=${port}`, '--format', '{{.Names}}'],
    ],
    { timeout: limit },
  )
  const [name, ...others] = stdout.trim().split('\n')
  assert.ok(name !== undefined && name !== '' && others.length === 0, 'Test container not found')
  return name
}

/**
 * Copies one database and its workspace repository while the service runs. The database comes first:
 * versions are kept in Git before the database refers to them and never move, so a later copy of
 * Git has every version the database needs. The manifest is read from the dump's own snapshot.
 */
export async function backup(source: { pool: Pool; repo: string }, directory: string) {
  const files = { database: join(directory, 'database.dump'), git: join(directory, 'git.bundle') }
  const url = new URL(source.pool.options.connectionString ?? '')
  const login = url.username
  const container = await containerOf(url.port)
  const client = await source.pool.connect()
  let manifest
  try {
    await client.query('begin isolation level repeatable read read only')
    await client.query("set local timezone='UTC'")
    const read: Read = async (sql) => {
      const { rows } = await client.query<{ result: unknown }>(sql)
      return rows[0]?.result
    }
    const point = checked(
      Type.Object({ snapshot: Type.String(), at: Type.String() }),
      await read(`select json_build_object('snapshot',pg_export_snapshot(),'at',now()) as result`),
    )
    // The whole database, so a schema added later is never left out. Local logins inside the
    // container need no password.
    await pipe(
      [
        ...['exec', container, 'pg_dump', '--format=custom', '--no-password'],
        ...[`--snapshot=${point.snapshot}`, `--username=${login}`, login],
      ],
      { to: files.database },
    )
    manifest = {
      at: new Date(point.at),
      owner: login,
      contents: await readContents(read),
      state: await readState(read),
      pins: await readPins(read),
    }
    await client.query('commit')
  } finally {
    // Ends the transaction if anything failed.
    client.release(true)
  }
  await git(['bundle', 'create', '--quiet', files.git, '--all'], source.repo)
  const refs = await readRefs(source.repo)
  const digests = { database: await digest(files.database), git: await digest(files.git) }
  return { files, manifest: { ...manifest, refs, digests } }
}
export type Backup = Awaited<ReturnType<typeof backup>>
export type Manifest = Backup['manifest']

export type Problem = {
  code:
    | 'database_backup_changed'
    | 'git_backup_changed'
    | 'rows_differ'
    | 'git_damaged'
    | 'refs_differ'
    | 'pinned_version_missing'
  detail: string[]
}
const found = (code: Problem['code'], detail: string[]): Problem[] =>
  detail.length ? [{ code, detail }] : []

/** Checks the files before restoring anything from them. */
export async function checkFiles({ files, manifest }: Backup): Promise<Problem[]> {
  const changed = async (kind: 'database' | 'git') =>
    (await digest(files[kind])) === manifest.digests[kind] ? [] : [files[kind]]
  return [
    ...found('database_backup_changed', await changed('database')),
    ...found('git_backup_changed', await changed('git')),
  ]
}

/** Tables whose rows are missing, added or changed. */
export function checkRows(expected: Contents, actual: Contents): Problem[] {
  const names = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort()
  return found(
    'rows_differ',
    names.filter((name) => !isDeepStrictEqual(expected[name], actual[name])),
  )
}

/** Unpacks the independent copy into a new bare repository. */
export async function restoreGit(bundle: string, repo: string) {
  await git(['clone', '--quiet', '--mirror', bundle, repo])
  // It must not depend on the backup it came from.
  await git(['remote', 'remove', 'origin'], repo)
}

export async function checkGit(
  repo: string,
  { refs, pins }: Pick<Manifest, 'refs' | 'pins'>,
): Promise<Problem[]> {
  const damage = await git(['fsck', '--full', '--strict'], repo).then(
    () => [],
    () => ['git fsck'],
  )
  const actual = new Set(await readRefs(repo))
  return [
    ...found('git_damaged', damage),
    ...found(
      'refs_differ',
      [...new Set(refs).symmetricDifference(actual)].map((ref) => ref.split(' ', 1).join()),
    ),
    ...found(
      'pinned_version_missing',
      pins.filter((pin) => !actual.has(`refs/dipper/versions/${pin} ${pin}`)),
    ),
  ]
}

/** Something an outside system says it did, under the key it was sent. */
export type Effect = { key: string; id: string }
export type Finding = Effect & {
  finding: 'recorded' | 'missing_send' | 'missing_request' | 'outside_id_differs'
  run: string | null
}

/**
 * Compares an outside system's own list with the restored records. `missing_send` was requested
 * before the backup and sent after it. `missing_request` is not in the backup at all. This cannot
 * find effects that the outside system does not list.
 */
export function reconcile(effects: Effect[], { runs }: Pick<State, 'runs'>): Finding[] {
  return effects.map(({ key, id }) => {
    const match = runs.find((entry) => entry.key === key)
    if (match === undefined) return { key, id, finding: 'missing_request', run: null }
    const finding =
      match.action !== 'happened'
        ? 'missing_send'
        : match.outside === id
          ? 'recorded'
          : 'outside_id_differs'
    return { key, id, finding, run: match.run }
  })
}

/**
 * An empty Postgres with no network at all: no published port, and no route to this machine or
 * beyond. Commands reach it only through Docker. It stops when this process ends, however it ends.
 */
export async function offlinePostgres() {
  const name = `dipper-restore-proof-${randomBytes(8).toString('hex')}`
  const child = spawn(
    'docker',
    [
      ...['run', '--rm', '--interactive', '--quiet', '--name', name, '--network', 'none'],
      ...['--tmpfs', '/var/lib/postgresql', '--env', 'POSTGRES_HOST_AUTH_METHOD=trust'],
      ...['--entrypoint', 'bash', image, '-c', script],
    ],
    { stdio: ['pipe', 'ignore', 'pipe'], detached: true },
  )
  child.stdin.on('error', () => {})
  let problem = ''
  child.stderr.setEncoding('utf8').on('data', (data: string) => {
    problem = (problem + data).slice(-2000)
  })
  let gone = false
  const stopped = once(child, 'close').then(
    () => (gone = true),
    () => (gone = true),
  )
  const inTime = () => Promise.race([stopped, delay(10_000, false, { ref: false })])
  const end = async () => {
    child.stdin.end()
    if (await inTime()) return
    try {
      await run('docker', ['stop', '-t', '2', name], { timeout: limit })
      if (!(await inTime())) throw new Error(`Docker did not remove container ${name}.`)
    } finally {
      child.kill('SIGKILL')
    }
  }
  let closing: Promise<void> | undefined
  const close = () => (closing ??= end())

  const psql = async (sql: string, database = 'postgres', options = '') =>
    (
      await run(
        'docker',
        [
          ...['exec', '--env', `PGOPTIONS=-c timezone=UTC ${options}`, name],
          ...['psql', '--username=postgres', `--dbname=${database}`, '--no-psqlrc', '--quiet'],
          ...['--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1', `--command=${sql}`],
        ],
        { timeout: limit, maxBuffer: 16 * 1024 * 1024 },
      )
    ).stdout.trim()
  const json = async (...args: Parameters<typeof psql>): Promise<unknown> => {
    const value: unknown = JSON.parse(await psql(...args))
    return value
  }

  try {
    const deadline = Date.now() + limit
    // While it sets itself up, Postgres listens only on its socket. Loopback means it is ready.
    const ready = () =>
      run('docker', ['exec', name, 'pg_isready', '--quiet', '--host=127.0.0.1']).then(
        () => true,
        () => false,
      )
    while (!(await ready())) {
      if (gone) throw new Error(`Postgres stopped before it was ready. ${problem.trim()}`)
      if (Date.now() > deadline) throw new Error('Postgres was not ready in time.')
      await delay(100)
    }
  } catch (error) {
    await close()
    throw error
  }

  const database = 'restored'
  return {
    name,
    close,
    /** All or nothing. The original owner exists here but can never sign in. */
    async restore({ files, manifest }: Backup) {
      assert.match(manifest.owner, /^test_[a-f0-9]+$/)
      await psql(`create role ${manifest.owner} nologin`)
      await psql(`create database ${database}`)
      await pipe(
        [
          ...['exec', '--interactive', name, 'pg_restore', '--username=postgres'],
          ...[`--dbname=${database}`, '--single-transaction', '--exit-on-error'],
        ],
        { from: files.database },
      )
    },
    read: (sql: string) => json(sql, database, '-c default_transaction_read_only=on'),
    /** Reads after a change that is always undone, to show that a check would notice it. */
    readChanged: (change: string): Read => {
      return (sql) => json(`begin; ${change}; ${sql}; rollback`, database)
    },
    /** What could let the copy act: a network, a published port, another session or a login. */
    async isolation() {
      const { stdout } = await run(
        'docker',
        [
          ...['inspect', '--format'],
          '{"network":{{json .HostConfig.NetworkMode}},"ports":{{json .NetworkSettings.Ports}}}',
          name,
        ],
        { timeout: limit },
      )
      const container: unknown = JSON.parse(stdout)
      const routes = await run('docker', ['exec', name, 'cat', '/proc/net/route'], {
        timeout: limit,
      })
      return {
        container,
        routes: routes.stdout.trim().split('\n').length - 1,
        sessions: await json(
          `select count(*) from pg_stat_activity
          where backend_type='client backend' and pid<>pg_backend_pid()`,
        ),
        logins: await json(
          "select count(*) from pg_roles where rolcanlogin and rolname<>'postgres'",
        ),
      }
    },
  }
}

/** True once Docker no longer has the container, running or stopped. */
export async function removed(container: string) {
  const { stdout } = await run(
    'docker',
    ['ps', '--all', '--quiet', '--filter', `name=^${container}$`],
    { timeout: limit },
  )
  return stdout.trim() === ''
}

// Let an acquisition finish and register its disposer before unwinding.
// Racing the proof against an interrupt could start a new container
// after disposal or release the original before its last query returned.
export async function disposable(
  prove: (stack: AsyncDisposableStack, signal: AbortSignal) => Promise<void>,
) {
  const controller = new AbortController()
  const stop = (signal: string) => controller.abort(new Error('Interrupted by ' + signal))
  process.on('SIGINT', stop).on('SIGTERM', stop)
  try {
    await using stack = new AsyncDisposableStack()
    await prove(stack, controller.signal)
    controller.signal.throwIfAborted()
  } finally {
    process.off('SIGINT', stop).off('SIGTERM', stop)
  }
}
