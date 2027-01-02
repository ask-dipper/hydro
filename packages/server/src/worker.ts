import { setTimeout as pause } from 'node:timers/promises'
import { closeRestricted, type Conversations } from '@hydro/conversation'
import { launch, type Durable } from '@hydro/durable'
import { checked, name, object, Type, uuid, type Pool } from '@hydro/kernel'
import type { SandboxDriver } from '@hydro/sandbox'
import { advance, publishNext, type Accounts, type Sources } from '@hydro/work'
import { commitVersion } from './version.ts'

const binding = object({
  origin: Type.String({ pattern: '^http://127\\.0\\.0\\.1:[1-9][0-9]{0,4}$' }),
  token: Type.String({ pattern: '^[a-zA-Z0-9_-]{16,256}$' }),
  rememberedSeconds: Type.Union([Type.Null(), Type.Integer({ minimum: 1, maximum: 86400 })]),
})
const accountMap = Type.Record(name, binding, { additionalProperties: false, maxProperties: 32 })

export function testAccounts(raw: string | undefined): Accounts {
  const accounts = checked(accountMap, JSON.parse(raw ?? '{}'))
  const seen = new Set<string>()
  for (const { origin } of Object.values(accounts)) {
    if (seen.has(origin) || new URL(origin).origin !== origin)
      throw new Error('Invalid test endpoint')
    seen.add(origin)
  }
  return new Map(Object.entries(accounts))
}

const message = object({
  id: Type.String(),
  run: uuid,
  kind: Type.Union([Type.Literal('start'), Type.Literal('wake')]),
})

// A crash between delivery and marking leaves the same message for replay.
// Independent runs must not be stranded by one temporarily undeliverable wake.
async function deliver(pool: Pool, engine: Durable) {
  const { rows } = await pool.query<Record<string, unknown>>(`
    select id::text,run,kind from outbox m
    where delivered_at is null and available_at<=clock_timestamp()
    and not exists(select from outbox first where first.run=m.run and first.delivered_at is null and first.id<m.id)
    order by m.id limit 32`)
  for (const row of rows) {
    const { id, run, kind } = checked(message, row)
    try {
      if (kind === 'start') await engine.start(run)
      else await engine.wake(run, 'outbox-' + id)
      await pool.query('update outbox set delivered_at=clock_timestamp() where id=$1', [id])
    } catch {
      console.error(JSON.stringify({ operation: 'delivery', outcome: 'retry', run }))
      await pool.query(
        "update outbox set available_at=clock_timestamp()+interval '1 second' where id=$1",
        [id],
      )
    }
  }
  return rows.length
}

export async function worker(
  pool: Pool,
  url: string,
  accounts: Accounts,
  turns: Conversations,
  sources: Sources,
  repo?: string,
  sandbox?: SandboxDriver,
) {
  const step = advance(pool, accounts, sources, sandbox)
  const engine = await launch(
    url,
    async (run) => {
      try {
        return await step(run)
      } catch {
        console.error(JSON.stringify({ operation: 'run.advance', outcome: 'retry', run }))
        throw new Error('Could not save run progress')
      }
    },
    async (turn) => {
      try {
        return await turns.advance(turn)
      } catch {
        console.error(JSON.stringify({ operation: 'turn.advance', outcome: 'retry', turn }))
        throw new Error('Could not save turn progress')
      }
    },
  )
  const idle = new AbortController()
  // Stop waiting for another poll, never interrupt an operation or skip its drain.
  const delay = async (ms: number) => {
    const { signal } = idle
    try {
      await pause(ms, undefined, { signal })
    } catch (error) {
      if (!signal.aborted) throw error
    }
  }
  let running = true
  let lastDelivery = 0
  let paused = false
  process.on('warning', (warning) => {
    if (warning.name === 'DurableWarning') paused = true
  })
  const pump = async () => {
    while (running) {
      try {
        const delivered = (await deliver(pool, engine)) + (await turns.deliver(engine))
        lastDelivery = performance.now()
        if (delivered === 0) await delay(75)
      } catch {
        console.error(JSON.stringify({ operation: 'delivery', outcome: 'unavailable' }))
        await delay(1000)
      }
    }
  }
  // Git can be slow. Do not tie up a run worker or keep a transaction open
  // while writing blobs. Its own durable queue is the publishing proposals.
  const publications = async () => {
    if (!repo) return
    while (running) {
      try {
        const more = await publishNext(
          pool,
          (base, definitions, publication) => commitVersion(repo, base, definitions, publication),
          closeRestricted,
        )
        if (!more) await delay(150)
      } catch {
        console.error(JSON.stringify({ operation: 'change.activate', outcome: 'retry' }))
        await delay(1000)
      }
    }
  }
  const drained = Promise.all([pump(), publications()])
  return {
    ready: () => running && !paused && lastDelivery > 0 && performance.now() - lastDelivery < 5000,
    async stop() {
      running = false
      idle.abort()
      turns.stop()
      await drained
      await engine.stop()
    },
  }
}
