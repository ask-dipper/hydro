import { checked, object, Type, uuid, type Operation, type Pool } from '@dipper/kernel'
import { chatOperations } from './operations.ts'
import { planner, complete, reader, type Generation, type Answer } from './steps.ts'
import type { Models } from './access.ts'

export { models, closeRestricted, type Models } from './access.ts'
export { migrateConversations } from './store.ts'

interface Delivery {
  startTurn(id: string): Promise<void>
  wakeTurn(id: string, deliveryId: string): Promise<void>
}

const signal = object({ id: Type.String(), turn: uuid, kind: Type.String() })
// A wake posted just before the workflow waits is safe: DBOS retains it.
// Do not make one blocked conversation hold up the others or poll a
// waiting approval by generating a fresh model request.
async function deliver(pool: Pool, worker: Delivery) {
  const { rows: signals } = await pool.query<Record<string, unknown>>(`
 select s.id::text,s.turn,s.kind from turn_signal s join conversation_turn t on t.id=s.turn
 where s.delivered_at is null and s.available_at<=clock_timestamp()
 and not exists(select from turn_signal start where start.turn=s.turn and start.id<s.id
   and start.kind='start' and start.delivered_at is null)
 and (s.kind<>'completion' or t.state<>'waiting' or not exists(
  select from run r where r.id=any(t.waiting) and r.state in ('queued','running','waiting')))
 order by s.id limit 32`)
  for (const raw of signals) {
    const { id, turn, kind } = checked(signal, raw)
    try {
      if (kind === 'start') await worker.startTurn(turn)
      else await worker.wakeTurn(turn, 'turn-' + id)
      await pool.query('update turn_signal set delivered_at=clock_timestamp() where id=$1', [id])
    } catch {
      await pool.query(
        "update turn_signal set available_at=clock_timestamp()+interval '1 second' where id=$1",
        [id],
      )
      console.error(JSON.stringify({ operation: 'turn.delivery', turn, outcome: 'retry' }))
    }
  }
  return signals.length
}

async function generate(pool: Pool, task: Generation, stop: AbortSignal): Promise<Answer> {
  const canceled = new AbortController()
  const signal = AbortSignal.any([stop, canceled.signal, AbortSignal.timeout(90_000)])
  let text = ''
  let updating = false
  // Only provisional output. A crash clears this attempt before regenerating.
  // Check for cancellation even when no text arrived.
  const pulse = async () => {
    if (updating) return
    updating = true
    try {
      const result = await pool.query(
        `update model_call m set partial=$2 where id=$1 and ended_at is null
        and not exists (select from conversation_input i where i.turn=m.turn)
        and not exists (select from conversation_turn t join conversation c on t.conversation=c.id
          where t.id=m.turn and c.closed)`,
        [task.attempt, JSON.stringify(text)],
      )
      if (result.rowCount !== 1) canceled.abort()
    } catch {
      canceled.abort()
    } finally {
      updating = false
    }
  }
  const timer = setInterval(() => {
    void pulse()
  }, 250)
  try {
    const reply = await task.model(task.request, signal, (delta) => {
      text += delta
      if (text.length > 32768) canceled.abort()
    })
    return { reply }
  } catch (error) {
    const { ModelError } = await import('@dipper/model')
    return error instanceof ModelError
      ? { error: error.code, usage: error.usage }
      : { error: 'unavailable', usage: null }
  } finally {
    clearInterval(timer)
  }
}

export function conversations(pool: Pool, operations: readonly Operation[], available: Models) {
  const plan = planner(pool, operations, available)
  const read = reader(pool, operations, available)
  const shutdown = new AbortController()
  let generating = 0
  return {
    operations: chatOperations(operations, available),
    stop: () => shutdown.abort(),
    deliver: (worker: Delivery) => deliver(pool, worker),
    async advance(id: string) {
      if (shutdown.signal.aborted) throw new Error('Stopping')
      if (generating >= 4) return { done: false as const, wakeAt: Date.now() + 500 }
      generating++
      try {
        const step = await plan(id)
        if ('lookup' in step) return await read(step)
        if (!('request' in step)) return step
        const answer = await generate(pool, step, shutdown.signal)
        // An interrupted charge stays on the ledger. The workflow can resume
        // from the last complete message when the host comes back.
        if (shutdown.signal.aborted) throw new Error('Interrupted')
        return await complete(pool, step, answer)
      } finally {
        generating--
      }
    },
  }
}
export type Conversations = ReturnType<typeof conversations>
