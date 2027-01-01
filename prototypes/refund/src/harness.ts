/** Starts the fake shop and the server as real processes, so killing them is a real crash. */
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { connect, DEFAULT_URL, reset } from './db.ts'
import { createKernel } from './kernel.ts'
import type { CrashPoint } from './crash.ts'

type Env = Record<string, string>
const here = import.meta.dirname

async function start(file: string, env: Env): Promise<{ child: ChildProcess; ready: string; output: () => string }> {
  const child = spawn(process.execPath, [`${here}/${file}`], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  let text = ''
  child.stderr!.on('data', (d) => { text += d })
  const ready = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${file} did not start:\n${text}`)), 20_000)
    child.stdout!.on('data', (d) => {
      text += d
      const line = text.match(/^READY(.*)$/m)
      if (line) { clearTimeout(timer); resolve(line[1]!.trim()) }
    })
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`${file} stopped (${code}):\n${text}`)) })
  })
  return { child, ready, output: () => text }
}

export async function until<T>(what: string, look: () => Promise<T | false | null | undefined>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const found = await look()
    if (found) return found
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${what}`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

export async function createWorld(env: Env = {}) {
  const name = `refund_test_${randomBytes(4).toString('hex')}`
  const admin = connect(process.env.DATABASE_URL ?? DEFAULT_URL)
  await admin.query(`create database ${name}`)
  const url = new URL(process.env.DATABASE_URL ?? DEFAULT_URL)
  url.pathname = `/${name}`
  const pool = connect(url.href)
  await reset(pool)

  const shop = await start('shop.ts', { SHOP_PORT: '0', SHOP_STATE: '' })
  const shopUrl = `http://127.0.0.1:${shop.ready}`
  const kernel = createKernel(pool, { shopUrl })
  let server: Awaited<ReturnType<typeof start>> | undefined

  const world = {
    kernel, pool,
    async startServer(options: { crashAt?: CrashPoint; release?: number } & Env | object = {}) {
      const { crashAt, release, ...rest } = options as { crashAt?: string; release?: number } & Env
      const wanted: Env = { DATABASE_URL: url.href, SHOP_URL: shopUrl, REQUEST_TIMEOUT_MS: '5000', ...env, ...rest,
        CRASH_AT: crashAt ?? '', SERVER_RELEASE: String(release ?? 1) }
      server = await start('server.ts', wanted)
    },
    /** Pulls the plug. */
    async killServer() {
      if (!server || server.child.exitCode !== null || server.child.signalCode) return
      const gone = once(server.child, 'exit')
      server.child.kill('SIGKILL')
      await gone
    },
    /** Waits for a planned crash to happen, and fails if it never does. */
    async crashed() {
      const { child } = server!
      await until('the planned crash', async () => child.signalCode === 'SIGKILL')
    },
    serverOutput: () => server?.output() ?? '',
    async shop(control: { mode?: string; rememberMs?: number }) {
      await fetch(`${shopUrl}/_control`, { method: 'POST', body: JSON.stringify(control) })
    },
    async shopLog(): Promise<{ refunds: { account: string; order: string; cents: number }[]; requests: number }> {
      return (await fetch(`${shopUrl}/_refunds`)).json() as never
    },
    async count(order: string) { return (await world.shopLog()).refunds.filter((r) => r.order === order).length },
    reaches: (run: string, status: string) =>
      until(`${run} to be ${status}`, async () => (await kernel.get(run)).status === status)
        .catch(async (e) => { throw new Error(`${e.message}\n${JSON.stringify(await kernel.get(run), null, 2)}\n${world.serverOutput()}`) }),
    waitsFor: (run: string, thing: string) =>
      until(`${run} to wait for ${thing}`, async () => (await kernel.get(run)).waiting_on?.for === thing)
        .catch(async (e) => { throw new Error(`${e.message}\n${JSON.stringify(await kernel.get(run), null, 2)}\n${world.serverOutput()}`) }),
    async end() {
      await world.killServer()
      shop.child.kill('SIGKILL')
      await pool.end()
      await new Promise((r) => setTimeout(r, 50))
      await admin.query(`drop database ${name} with (force)`)
      await admin.end()
    },
  }
  return world
}
export type World = Awaited<ReturnType<typeof createWorld>>
