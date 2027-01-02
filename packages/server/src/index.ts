import { text } from 'node:stream/consumers'
import { createHmac } from 'node:crypto'
import { serve } from '@hono/node-server'
import { identity, endRestoredSessions } from '@hydro/identity'
import { createDockerSandbox } from '@hydro/sandbox'
import { conversations, models, migrateConversations } from '@hydro/conversation'
import {
  catalog,
  currentWorkspace,
  migrate,
  object,
  one,
  Pool,
  transaction,
  Type,
} from '@hydro/kernel'
import {
  checkContracts,
  definitions,
  migrateWork,
  operations,
  pendingRecovery,
  quarantine,
  recoveryOperations,
} from '@hydro/work'
import { readers } from './connectors.ts'
import { testAccounts, worker } from './worker.ts'
import { init } from './init.ts'
import { install } from './install.ts'
import { validate } from './validate.ts'
import { recover } from './recover.ts'
import { api } from './http.ts'
import { migrateDevices } from './device.ts'
import { verifyRecovery } from './restore.ts'

const ownership = object({ acquired: Type.Boolean() })

// Do not even construct the network clients or launch DBOS on a restored
// installation. Launch can execute pending work before it returns.
async function startWorkers(pool: Pool, url: string, repository: string | undefined) {
  const accounts = new Map(testAccounts(process.env['DIPPER_TEST_ACCOUNTS']))
  const { probes, sources, writeAccounts } = readers(
    process.env['DIPPER_SHOPS'],
    process.env['DIPPER_WAREHOUSES'],
  )
  for (const [account, binding] of writeAccounts) {
    if (accounts.has(account)) throw new Error('Duplicate account binding')
    accounts.set(account, binding)
  }
  delete process.env['DIPPER_SHOPS']
  delete process.env['DIPPER_WAREHOUSES']
  delete process.env['DIPPER_TEST_ACCOUNTS']
  // Postgres publication is a disposable proof. It is never enabled by
  // configuring a real warehouse or merely granting access in a workspace.
  if (process.env['DIPPER_TEST_PUBLICATIONS'] !== '1') sources.clear()
  const work = operations(accounts, Boolean(repository), probes, sources)
  const turns = conversations(pool, catalog(work), models(process.env['DIPPER_MODELS']))
  delete process.env['DIPPER_MODELS']
  const sandbox = createDockerSandbox({
    isolation: process.env['DIPPER_SANDBOX_MODE'] === 'development' ? 'development' : 'production',
  })
  const jobs = await worker(pool, url, accounts, turns, sources, repository, sandbox)
  return { probes, jobs, exposed: [...work, ...turns.operations] }
}

async function main() {
  // Before any setting is read: these modes need no database, secret or running server.
  if (process.argv[2] === 'init') {
    const [directory, admin, ...rest] = process.argv.slice(3)
    if (!directory || !admin || rest.length) {
      console.error('Use: pnpm --silent serve init DIRECTORY ADMIN_NAME')
      process.exitCode = 2
      return
    }
    const result = await init(directory, admin)
    console.log(JSON.stringify(result))
    if (!result.ok) process.exitCode = 1
    return
  }
  if (process.argv[2] === 'validate') {
    const [repo, ...rest] = process.argv.slice(3)
    if (!repo || rest.length) {
      console.error('Use: pnpm serve validate REPO')
      process.exitCode = 2
      return
    }
    const result = await validate(repo)
    console.log(JSON.stringify(result))
    if (!result.ok) process.exitCode = 1
    return
  }
  const url = process.env['DIPPER_DATABASE_URL']
  const secret = process.env['DIPPER_AUTH_SECRET']
  const port = Number(process.env['DIPPER_PORT'] ?? '4780')
  const [, , mode, arg, ...extra] = process.argv
  const repository = process.env['DIPPER_WORKSPACE']
  if (
    !url ||
    !secret ||
    secret.length < 32 ||
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535 ||
    (mode !== undefined &&
      !(mode === 'install' && arg && !extra.length) &&
      !(mode === 'first' && repository && arg === undefined) &&
      !(mode === 'quarantine' && arg && extra.length === 2 && extra[0] && extra[1]) &&
      !(mode === 'review' && !arg && repository) &&
      !(mode === 'recover' && arg && extra.length === 1 && extra[0] && repository))
  ) {
    console.error(
      'Set DIPPER_DATABASE_URL and DIPPER_AUTH_SECRET. Use: pnpm serve [init DIRECTORY ADMIN_NAME | validate REPO | install REPO < accounts.json | first < accounts.json | recover PREVIOUS REPLACEMENT | quarantine ADMIN REVISION SNAPSHOT_UTC | review]. First start, review and administrator replacement require DIPPER_WORKSPACE.',
    )
    process.exitCode = 2
    return
  }
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 5000 })
  pool.on('error', () => console.error('Database connection lost.'))
  const guard = await pool.connect()
  guard.on('error', () => {
    console.error('Server lock lost.')
    process.exit(1)
  })
  const { acquired } = await one(
    guard,
    ownership,
    "select pg_try_advisory_lock(hashtext('dipper.server')) acquired",
  )
  if (!acquired) throw new Error('Server already running')
  await migrate(pool)
  await migrateWork(pool)
  await migrateDevices(pool)
  await migrateConversations(pool)
  const hold = await pendingRecovery(guard)
  if (mode !== 'quarantine' && Boolean(hold) !== (mode === 'review')) {
    if (hold)
      console.error(
        'Recovery is active. For a new restore run quarantine again. To continue the same incident remove all connection and model settings and use pnpm serve review.',
      )
    throw new Error('Recovery mode mismatch')
  }
  if (
    (mode === 'review' || mode === 'quarantine') &&
    [
      'DIPPER_MODELS',
      'DIPPER_SHOPS',
      'DIPPER_WAREHOUSES',
      'DIPPER_TEST_ACCOUNTS',
      'DIPPER_TEST_PUBLICATIONS',
    ].some((k) => process.env[k] !== undefined)
  )
    throw new Error('Recovery requires an isolated server')
  // A reviewer signs in to one incident only. That session cannot
  // authenticate against an ordinary server or another recovery window.
  const ids = await identity(
    pool,
    hold
      ? createHmac('sha256', secret)
          .update('dipper.recovery/' + hold.recovery)
          .digest('hex')
      : secret,
  )
  if (mode === 'quarantine') {
    if (!arg || !extra[0] || !extra[1]) throw new Error('Incomplete restore request')
    const input = { reviewer: arg, revision: extra[0], snapshot: extra[1] }
    const job = await transaction(pool, async (tx) => {
      const workspace = await currentWorkspace(tx, true)
      const prior = await tx.query('select 1 from conversation limit 1')
      const job = await quarantine(tx, workspace, input, Boolean(prior.rowCount))
      await endRestoredSessions(tx)
      await tx.query('delete from agent_token')
      await tx.query('delete from device_request')
      await tx.query('delete from challenge')
      return job
    })
    console.log(JSON.stringify(job))
    guard.release(true)
    await pool.end()
    return
  }
  // One installation and its first start share the same database lock.
  // Never treat an existing installation as a request to resume or rekey.
  let installed: Awaited<ReturnType<typeof install>> | undefined
  if (mode === 'first' || mode === 'install') {
    const repo = mode === 'first' ? repository : arg
    if (!repo || (mode === 'first' && process.stdin.isTTY))
      throw new Error('Expected accounts on standard input')
    if (mode === 'first' && (await guard.query('select 1 from workspace')).rowCount) {
      console.error(
        'Already installed. Check the database and workspace before restarting without first.',
      )
      throw new Error('Existing workspace')
    }
    const raw: unknown = JSON.parse(await text(process.stdin))
    installed = await install(pool, ids, repo, raw)
    if (mode === 'install') {
      console.log(JSON.stringify(installed))
      guard.release(true)
      await pool.end()
      return
    }
    console.log(JSON.stringify({ installed }))
  }

  if (mode === 'recover' && arg && extra[0]) {
    const result = await recover(pool, repository, { previous: arg, replacement: extra[0] })
    console.log(JSON.stringify(result))
    guard.release(true)
    await pool.end()
    return
  }
  if (!hold) await recover(pool, repository)
  // Do not serve partial installations or upgrade past incompatible definitions.
  const { rows } = await guard.query<Record<string, unknown>>(
    'select revision,definitions from workspace',
  )
  const snapshot = definitions(rows[0])
  const { revision } = snapshot
  if (installed && installed.revision !== revision) throw new Error('Installed revision changed')
  await transaction(pool, (tx) => checkContracts(tx, snapshot, true))
  if (hold) await verifyRecovery(guard, repository, snapshot, hold)
  const { jobs, exposed, probes } = hold
    ? {
        probes: new Map(),
        jobs: { ready: () => false, stop: () => Promise.resolve() },
        exposed: recoveryOperations(hold),
      }
    : await startWorkers(pool, url, repository)
  // Bind the grant audience to the actual listener, never a Host header.
  // Port zero lets local demos use an ephemeral port.
  let app: ReturnType<typeof api> | undefined
  const server = serve(
    {
      hostname: '127.0.0.1',
      port,
      fetch: (request) => (app ? app.fetch(request) : new Response(null, { status: 503 })),
    },
    (address) => {
      const url = 'http://127.0.0.1:' + address.port
      app = api(pool, ids, exposed, jobs.ready, url, probes, hold?.reviewer)
      console.log(
        JSON.stringify({ url, revision, ...(hold && { recovery: hold.recovery, worker: false }) }),
      )
    },
  )
  let stopping = false
  // Stays registered while draining. One Ctrl+C can arrive twice, from the terminal and from
  // pnpm, and an unhandled repeat would kill work in progress.
  const close = () => {
    if (stopping) return
    stopping = true
    console.error('Stopping. Work in progress has up to 10 seconds to finish.')
    setTimeout(() => process.exit(1), 10000).unref()
    // A request still active at close() can become an idle keep-alive
    // connection after the last reply. Do not wait for its client timeout.
    const reap = setInterval(() => {
      if ('closeIdleConnections' in server) server.closeIdleConnections()
    }, 100).unref()
    server.close(() => {
      clearInterval(reap)
      void jobs
        .stop()
        .then(async () => {
          guard.release(true)
          await pool.end()
          process.exit(0)
        })
        .catch(() => process.exit(1))
    })
  }
  process.on('SIGINT', close)
  process.on('SIGTERM', close)
}
if (import.meta.main)
  await main().catch(() => {
    console.error(
      'Unable to start. Check configuration, workspace definitions, database and single-server ownership.',
    )
    process.exit(1)
  })
