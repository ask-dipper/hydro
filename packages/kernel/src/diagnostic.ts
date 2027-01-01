import { pino } from 'pino'
import type { Pool } from './db.ts'

const log = pino({ base: null }, process.stderr)
let writing = 0
let dropped = 0

// Only internal operation names, generated IDs and stable outcome codes enter
// diagnostics. A full buffer or a failed observer cannot change a decision.
export function observe(pool: Pool, trace: string, operation: string, run: string | null = null) {
  const start = performance.now()
  const started = new Date()
  log.info({ trace, operation, run }, 'start')
  return (outcome: string, linked = run, attempt?: number) => {
    const durationMs = performance.now() - start
    log.info({ trace, operation, run: linked, attempt, outcome, durationMs }, 'finish')
    if (writing >= 16 || pool.waitingCount > 0) {
      dropped++
      return
    }
    writing++
    void pool
      .query(
        `insert into diagnostic(slot,trace,operation,run,attempt,started,duration_ms,outcome)
      values (nextval('diagnostic_slot')%4096,$1,$2,$3,$4,$5,$6,$7)
      on conflict(slot) do update set trace=excluded.trace,operation=excluded.operation,
      run=excluded.run,attempt=excluded.attempt,started=excluded.started,
      duration_ms=excluded.duration_ms,outcome=excluded.outcome`,
        [trace, operation, linked, attempt ?? null, started, durationMs, outcome],
      )
      .catch(() => {
        dropped++
      })
      .finally(() => {
        writing--
      })
  }
}

export function diagnosticDrops() {
  return dropped
}
