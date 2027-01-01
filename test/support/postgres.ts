import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { Socket } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { Client } from 'pg'

const run = promisify(execFile)

export const image = 'postgres:18.7'
/** Covers downloading the image the first time. A normal start takes a few seconds. */
const startLimit = 120_000
const stopLimit = 10_000
const commandLimit = 15_000

/**
 * The container stops when Postgres exits or when its input closes. Our process holds that input
 * open, so the container also goes away if we crash or are killed before calling `close`.
 */
export const script = `exec 3<&0
docker-entrypoint.sh postgres </dev/null >/dev/null 2>&1 3<&- &
cat <&3 >/dev/null &
wait -n`

/** One running container. Only this module holds its administrator password. */
interface Cluster {
  /** Runs statements one at a time as the administrator, in the given database. */
  admin<T>(work: (client: Client) => Promise<T>, database?: string): Promise<T>
  url(user: string, password: string): string
  stop(): Promise<void>
  hasStopped(): boolean
  /** Databases handed out and not yet closed. */
  open: number
}

/** Shared by this process, so each test file pays for one container start, not one per test. */
let shared: Promise<Cluster> | undefined

/**
 * Creates an empty Postgres database, reachable only from this machine. Calls in one process share
 * a container, never data: each gets its own database and its own login, which cannot administer the
 * server or enter another call's databases. `close` disconnects and deletes everything that login
 * owns, and is safe to call repeatedly. The container stops when the process ends, however it ends.
 * `url` contains the password, so don't log it.
 */
export async function postgres(): Promise<{ url: string; close(): Promise<void> }> {
  const cluster = await (shared ??= share())
  cluster.open++
  const name = `test_${randomBytes(8).toString('hex')}`
  const password = randomBytes(24).toString('hex')

  const attempt = async (work: (client: Client) => Promise<void>) => {
    try {
      await cluster.admin(work)
    } catch (error) {
      // What is left behind is unknown, so nothing may use this container again.
      if (cluster.hasStopped()) throw error
      try {
        await cluster.stop()
      } catch (stopError) {
        throw new AggregateError([error, stopError], 'A test database may still exist.', {
          cause: error,
        })
      }
      throw error
    }
  }
  const remove = async () => {
    try {
      // A stopped container has already lost its data.
      if (!cluster.hasStopped()) await attempt((client) => removeLogin(client, name))
    } finally {
      cluster.open--
    }
  }

  try {
    await attempt(async (client) => {
      // Tests may create more databases, but not roles.
      await client.query(`create role ${name} login createdb password '${password}'`)
      await client.query(`create database ${name} owner ${name}`)
      await client.query(`revoke all on database ${name} from public`)
    })
  } catch (error) {
    cluster.open--
    throw error
  }
  let closing: Promise<void> | undefined
  return { url: cluster.url(name, password), close: () => (closing ??= remove()) }
}

/** Disconnects a login, then deletes its databases and the login itself. */
async function removeLogin(client: Client, name: string) {
  await client.query(`alter role ${name} nologin`)
  await client.query(
    'select pg_terminate_backend(pid, 5000) from pg_stat_activity where usename=$1',
    [name],
  )
  const { rows } = await client.query<{ datname: string }>(
    'select datname from pg_database where datdba=$1::regrole',
    [name],
  )
  for (const { datname } of rows)
    await client.query(`drop database ${client.escapeIdentifier(datname)} with (force)`)
  // Postgres refuses this while the login still owns anything, so success proves nothing is left.
  await client.query(`drop role ${name}`)
}

/** Starts the container this process shares, and stops it once nothing else is left to do. */
async function share(): Promise<Cluster> {
  let cluster: Cluster | undefined
  let forgotten = false
  const forget = () => {
    // Runs again once the container is gone, when `shared` may already be its replacement.
    if (forgotten) return
    forgotten = true
    shared = undefined
    process.off('beforeExit', finish)
  }
  // Node repeats this event if closing a database gave it more to do. A database that is never
  // closed is left to the container's input, which closes with the process.
  const finish = () => {
    if (cluster?.open === 0) void cluster.stop()
  }
  try {
    cluster = await start(forget)
    process.on('beforeExit', finish)
    return cluster
  } catch (error) {
    forget()
    throw error
  }
}

/** Starts Postgres in Docker. Its data lives in the container's memory. */
async function start(onStop: () => void): Promise<Cluster> {
  const id = randomBytes(8).toString('hex')
  const name = `dipper-test-postgres-${id}`
  const password = randomBytes(24).toString('hex')

  const container = spawn(
    'docker',
    [
      ...['run', '--rm', '--interactive', '--quiet', '--name', name],
      ...['--publish', '127.0.0.1::5432'],
      // Replaces the volume that the image would otherwise create.
      ...['--tmpfs', '/var/lib/postgresql'],
      // Only the variable's name, so the password stays out of the process list.
      ...['--env', 'POSTGRES_PASSWORD'],
      ...['--entrypoint', 'bash', image, '-c', script],
    ],
    {
      env: { ...process.env, POSTGRES_PASSWORD: password },
      stdio: ['pipe', 'ignore', 'pipe'],
      // Ctrl+C in a terminal reaches only our process, which can then close in its own order.
      detached: true,
    },
  )
  // Closing the input of a container that already stopped is not a failure.
  container.stdin.on('error', () => {})
  // Postgres output is discarded inside the container, so this holds only Docker's own errors.
  let dockerError = ''
  container.stderr.setEncoding('utf8').on('data', (text: string) => {
    dockerError = (dockerError + text).slice(-2_000)
  })
  let gone = false
  const stopped = new Promise<void>((resolve) => {
    container.once('close', () => {
      gone = true
      onStop()
      resolve()
    })
  })
  await once(container, 'spawn')

  const stopsInTime = () =>
    Promise.race([stopped.then(() => true), sleep(stopLimit, false, { ref: false })])
  const end = async () => {
    onStop()
    container.ref()
    container.stdin.end()
    if (await stopsInTime()) return
    // Still attached, so this name is our container's. Once stopped, Docker removes it (`--rm`).
    try {
      await run('docker', ['stop', '-t', '2', name], { timeout: commandLimit })
      if (!(await stopsInTime())) throw new Error(`Docker did not remove container ${name}.`)
    } finally {
      container.kill('SIGKILL')
    }
  }
  let stopping: Promise<void> | undefined
  const stop = () => (stopping ??= end())

  try {
    const deadline = Date.now() + startLimit
    let port: number | undefined
    let refusal: unknown
    while (Date.now() < deadline) {
      if (container.exitCode !== null || container.signalCode !== null) {
        await stopped
        throw new Error(`Postgres stopped before it was ready. ${dockerError.trim()}`.trim())
      }
      port ??= await publishedPort(name)
      if (port !== undefined) {
        const address = `127.0.0.1:${port}`
        const url = (user: string, secret: string, database = user) =>
          `postgres://${user}:${secret}@${address}/${database}`
        const admin: Cluster['admin'] = (work, database) =>
          connected(url('postgres', password, database), work)
        refusal = await tryLogin(url('postgres', password))
        if (refusal === undefined) {
          await isolate(admin)
          // Forgetting `close` must not keep the process running. Exiting closes the input.
          container.unref()
          for (const pipe of [container.stdin, container.stderr]) {
            if (pipe instanceof Socket) pipe.unref()
          }
          return { admin, url, stop, hasStopped: () => gone, open: 0 }
        }
      }
      await sleep(100)
    }
    throw new Error(`Postgres was not ready within ${startLimit / 1000} seconds.`, {
      cause: refusal,
    })
  } catch (error) {
    try {
      await stop()
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Postgres did not start, and container ${name} may still exist.`,
        { cause: error },
      )
    }
    throw error
  }
}

/** The port Docker chose, or undefined while the container is still starting. */
async function publishedPort(name: string): Promise<number | undefined> {
  try {
    const { stdout } = await run('docker', ['port', name, '5432/tcp'], { timeout: commandLimit })
    const port = /^127\.0\.0\.1:(\d+)$/m.exec(stdout)?.[1]
    return port === undefined ? undefined : Number(port)
  } catch {
    return undefined
  }
}

/**
 * Keeps logins out of each other's databases. Postgres lets everyone connect to a new database, and
 * tests may create their own, so every copy of `template1` admits only its owner.
 */
async function isolate(admin: Cluster['admin']) {
  await admin(async (client) => {
    await client.query('create schema test_isolation')
    await client.query(`create function test_isolation.owner_only() returns event_trigger
      language plpgsql set search_path = pg_catalog as $$ begin
        if not exists (select 1 from pg_database
          where datname = current_database() and datdba = session_user::regrole)
        then raise insufficient_privilege using message = 'This database belongs to another test.';
        end if;
      end $$`)
    await client.query(`create event trigger owner_only on login
      execute function test_isolation.owner_only()`)
    await client.query('revoke all on database template1, postgres from public')
    // A copy of this one would admit everyone.
    await client.query('alter database template0 is_template false')
  }, 'template1')
}

/** Connects for one piece of work. */
async function connected<T>(url: string, work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({
    connectionString: url,
    connectionTimeoutMillis: commandLimit,
    query_timeout: commandLimit,
  })
  // Without a listener, a connection lost after login would crash the process.
  client.on('error', () => {})
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

/**
 * Logs in and out, returning the error if that failed. An open port is not enough: Docker opens it
 * early, and Postgres refuses logins until it has finished starting.
 */
async function tryLogin(url: string): Promise<unknown> {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 1_000 })
  // Without a listener, a connection lost after login would crash the process.
  client.on('error', () => {})
  try {
    await client.connect()
    await client.end()
    return undefined
  } catch (error) {
    return error
  }
}
