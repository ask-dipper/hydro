/** Runs the work. DBOS remembers which refunds are in progress and resumes them after a restart. */
import { DBOS } from '@dbos-inc/dbos-sdk'
import pg from 'pg'
import { connect, DEFAULT_URL } from './db.ts'
import { createKernel } from './kernel.ts'
import { crashPoint } from './crash.ts'

const url = process.env.DATABASE_URL ?? DEFAULT_URL
const number = (name: string) => process.env[name] ? Number(process.env[name]) : undefined
const release = number('SERVER_RELEASE') ?? 1

// Only one server may work at a time. The lock belongs to this connection, so it ends if we die.
const guard = new pg.Client({ connectionString: url })
guard.on('error', (e) => { console.error('Lost the server lock:', e.message); process.exit(1) })
await guard.connect()
await guard.query('select pg_advisory_lock(7331)')

const pool = connect(url)
const kernel = createKernel(pool, {
  shopUrl: process.env.SHOP_URL, approvalTtlMs: number('APPROVAL_TTL_MS'), requestTimeoutMs: number('REQUEST_TIMEOUT_MS'),
})

const refund = DBOS.registerWorkflow(async (run: string) => {
  for (;;) {
    // Stands in for a later release that adds a step while old refunds are still waiting.
    if (release >= 2 && await DBOS.patch('note-release')) {
      await DBOS.runStep(async () => release, { name: 'note_release' })
    }
    const step = await DBOS.runStep(() => kernel.advance(run),
      { name: 'advance', retriesAllowed: true, maxAttempts: 10, intervalSeconds: 0.5, maxIntervalSeconds: 30 })
    if (step.done) return step.state
    await DBOS.recv('wake', { deadlineEpochMS: step.wakeAt ?? (await DBOS.now()) + 86_400_000 })
  }
}, { name: 'refund' })

DBOS.setConfig({
  name: 'refund-prototype', systemDatabaseUrl: url, logLevel: process.env.DBOS_LOG ?? 'error',
  // Fixed on purpose. By default a new release would not pick up refunds started by the old one.
  applicationVersion: 'refund-prototype',
})
await DBOS.launch()

/** Hands saved messages to DBOS. Repeating one is harmless: each start and wake has a fixed ID. */
async function deliver() {
  const { rows } = await pool.query('select id, run, kind from outbox where delivered_at is null order by id limit 50')
  for (const m of rows) {
    if (m.kind === 'start') await DBOS.startWorkflow(refund, { workflowID: m.run })(m.run)
    else await DBOS.send(m.run, m.id, 'wake', `outbox-${m.id}`)
    await crashPoint('before_delivery_marked')
    await pool.query('update outbox set delivered_at = now() where id = $1', [m.id])
  }
}
console.log('READY')
for (;;) {
  await deliver().catch((e) => console.error('Could not deliver messages, will retry:', e.message))
  await new Promise((r) => setTimeout(r, 50))
}
