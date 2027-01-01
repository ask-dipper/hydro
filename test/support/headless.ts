import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { text } from 'node:stream/consumers'
import { promisify } from 'node:util'
import { Pool } from 'pg'
import { stringify } from 'yaml'
import { postgres } from './postgres.ts'

const root = resolve(import.meta.dirname, '../..')
const serverEntry = 'packages/server/src/index.ts'
const cliEntry = 'packages/cli/src/index.ts'
const git = promisify(execFile)
const secret = () => randomBytes(24).toString('hex')
/**
 * Tests start hundreds of processes from the same source, so they share its compiled code. Node
 * recompiles files that changed. Beside the dependencies, only someone who could already replace
 * those can write here.
 */
const compiled = join(root, 'node_modules/.cache/node-compile')
await mkdir(compiled, { recursive: true, mode: 0o700 })
const env = {
  PATH: process.env['PATH'],
  HOME: process.env['HOME'],
  NODE_ENV: 'production',
  NODE_COMPILE_CACHE: compiled,
}
const command = async (source: string, args: string[], extra: NodeJS.ProcessEnv, input = '') => {
  const child = spawn(process.execPath, args, {
    env: { ...env, ...extra },
    cwd: source,
    timeout: 15000,
  })
  const stdout = text(child.stdout),
    stderr = text(child.stderr)
  const exit: Promise<unknown[]> = once(child, 'close')
  child.stdin.on('error', () => {}) // An early refusal can close stdin before the write.
  child.stdin.end(input)
  const [code] = await exit
  return {
    code: typeof code === 'number' ? code : -1,
    stdout: (await stdout).trim(),
    stderr: (await stderr).trim(),
  }
}

export type Result = Awaited<ReturnType<typeof command>>
export function success(reply: Result): unknown {
  assert.equal(reply.code, 0, reply.stderr)
  const body: unknown = JSON.parse(reply.stdout)
  return body
}

export function result(reply: Result): unknown {
  const body = success(reply)
  assert.ok(typeof body === 'object' && body !== null && 'result' in body)
  return body.result
}

export function refused(reply: Result, code: string) {
  assert.equal(reply.code, 1)
  assert.equal(reply.stdout, '')
  const body: unknown = JSON.parse(reply.stderr.split('\n').at(-1) ?? '')
  assert.partialDeepStrictEqual(body, { code })
}

/** Switch the installed checkout in the upgrade proof without changing data or sessions. */
export async function headless(source = root, database?: { url: string; close(): Promise<void> }) {
  const db = database ?? (await postgres())
  const pool = new Pool({ connectionString: db.url })
  const home = await mkdtemp(join(tmpdir(), 'dipper-'))
  const repo = join(home, 'workspace')
  const directory = join(repo, 'definitions')
  const config = {
    DIPPER_DATABASE_URL: db.url,
    DIPPER_AUTH_SECRET: secret(),
    DIPPER_PORT: '0',
    DIPPER_WORKSPACE: repo,
  }
  type People = { name: string; email: string; password: string }[]
  const resumeInstall = (people: People) =>
    command(source, [join(source, serverEntry), 'install', repo], config, JSON.stringify(people))
  let logs = ''
  let url = ''
  let stopServer: (crash: boolean, limit: number) => Promise<void> = async () => {}
  let signal: (name: 'SIGINT' | 'SIGTERM') => void = () => {}
  async function endServer(crash: boolean, limit: number) {
    const current = stopServer
    stopServer = async () => {}
    await current(crash, limit)
  }
  const stop = (crash = false) => endServer(crash, 5000)

  return {
    get logs() {
      return logs
    },
    get url() {
      return url
    },
    home,
    repo,
    pool,
    host: (...args: string[]) => command(source, [join(source, serverEntry), ...args], config),
    async pinned(revision: string) {
      const kept = await git('git', ['rev-parse', '--verify', 'refs/dipper/versions/' + revision], {
        cwd: repo,
      })
      return kept.stdout.trim()
    },
    use(next: string) {
      source = next
    },
    resumeInstall,
    first: (people: People) =>
      command(source, [join(source, serverEntry), 'first'], config, JSON.stringify(people)),
    async prepare(files: Record<string, unknown>) {
      await mkdir(directory, { recursive: true })
      await git('git', ['init', '-q'], { cwd: repo })
      for (const [file, object] of Object.entries(files))
        await writeFile(join(directory, file + '.yaml'), stringify(object))
      await git('git', ['add', 'definitions'], { cwd: repo })
      await git(
        'git',
        [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.com',
          'commit',
          '-qm',
          'First workspace',
        ],
        { cwd: repo },
      )
      const { stdout } = await git('git', ['rev-parse', 'HEAD'], { cwd: repo })
      return stdout.trim()
    },
    async install(files: Record<string, unknown>, people: People) {
      const base = await this.prepare(files)
      const setup = await resumeInstall(people)
      assert.deepEqual(success(setup), { revision: base, people: people.length })
      return base
    },
    async start(
      accounts: Record<
        string,
        { origin: string; token: string; rememberedSeconds: number | null }
      > = {},
      preload?: string,
      readers?: {
        DIPPER_SHOPS?: string
        DIPPER_WAREHOUSES?: string
        DIPPER_TEST_METRICS?: string
        DIPPER_MODELS?: string
        DIPPER_TEST_PUBLICATIONS?: '1'
      },
      mode?: 'review' | { revision: string; people: People },
    ) {
      const first = typeof mode === 'object' ? mode : undefined
      const child = spawn(
        process.execPath,
        [
          ...(preload ? ['--import', preload] : []),
          join(source, serverEntry),
          ...(first ? ['first'] : mode ? ['review'] : []),
        ],
        {
          cwd: source,
          env: {
            ...env,
            ...config,
            ...readers,
            ...(mode !== 'review' || Object.keys(accounts).length
              ? { DIPPER_TEST_ACCOUNTS: JSON.stringify(accounts) }
              : {}),
            // A preload's address holds this test's credentials, and Node would save it.
            ...(preload && { NODE_COMPILE_CACHE_READONLY: '1' }),
          },
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      )
      const end: Promise<unknown[]> = once(child, 'close')
      child.stdin.on('error', () => {})
      child.stdin.end(first ? JSON.stringify(first.people) : '')
      child.stderr.setEncoding('utf8').on('data', (text: string) => {
        logs += text
      })
      signal = (name) => child.kill(name)
      stopServer = async (crash, limit) => {
        child.kill(crash ? 'SIGKILL' : 'SIGTERM')
        const timeout = setTimeout(() => child.kill('SIGKILL'), limit)
        const [code, signal] = await end
        clearTimeout(timeout)
        if (crash) assert.equal(signal, 'SIGKILL')
        else assert.equal(code, 0, logs)
      }
      const lines = createInterface({ input: child.stdout })
      const wait = setTimeout(() => child.kill('SIGKILL'), 15000)
      try {
        let installed = false
        for await (const line of lines) {
          const start: unknown = JSON.parse(line)
          if (first && !installed) {
            assert.deepEqual(start, {
              installed: { revision: first.revision, people: first.people.length },
            })
            installed = true
            continue
          }
          if (
            typeof start !== 'object' ||
            !start ||
            !('url' in start) ||
            typeof start.url !== 'string'
          )
            continue
          if (first) assert.partialDeepStrictEqual(start, { revision: first.revision })
          assert.match(start.url, /^http:\/\/127\.0\.0\.1:\d+$/)
          url = start.url
          config.DIPPER_PORT = new URL(url).port
          return
        }
        throw new Error('Server stopped before readiness: ' + logs)
      } finally {
        clearTimeout(wait)
      }
    },
    stop,
    // The interactive playground can have a long user query in flight.
    // Let the server enforce its 10 s deadline. Tests still require 5 s.
    drain: () => endServer(false, 12000),
    /** Signals the server without waiting for it to stop. */
    signal: (name: 'SIGINT' | 'SIGTERM') => signal(name),
    cli(person: string, args: string[], input = '') {
      return command(
        source,
        [join(source, cliEntry), ...args],
        { DIPPER_URL: url, DIPPER_HOME: join(home, person) },
        input,
      )
    },
    async close() {
      try {
        await stop()
      } finally {
        await pool.end()
        await db.close()
        await rm(home, { recursive: true, force: true })
      }
    },
  }
}
