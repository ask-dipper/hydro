import { setTimeout as sleep } from 'node:timers/promises'
import { line, type Call } from './chat.ts'

const defaultSeconds = 300
const maxSeconds = 3600
// Each check is an audited read. Slow down quickly rather than fill the audit trail.
const firstDelay = 500
const maxDelay = 10_000

export const waitUsage = `dipper run wait --input '{"run":"UUID"}' [--timeout SECONDS]
  Check a run until it finishes or needs someone. Default ${defaultSeconds} seconds, at most ${maxSeconds}. Prints one JSON object.
  Exit 0 only for succeeded. Waiting, needs_review, failed, canceled, refusals and timeouts exit 1. Ctrl+C exits 130.
  Every check is an audited run.show. Stopping the wait never cancels the run.`

const uuid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const states = [
  'queued',
  'running',
  'waiting',
  'needs_review',
  'succeeded',
  'failed',
  'canceled',
] as const
type State = (typeof states)[number]

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Keep only what is needed to decide. A run's inputs and answers can be private. */
function observe(reply: object, run: string) {
  const result = isObject(reply) ? reply['result'] : undefined
  if (!isObject(result) || result['run'] !== run) throw new Error('Unexpected response')
  // Guessing about a state from a newer server could wait forever or report false success.
  const state = states.find((known) => known === result['state'])
  const { reason, decisions, information } = result
  if (!state || !Array.isArray(decisions)) throw new Error('Unexpected response')
  const asked: unknown[] = decisions
  const pending = [...asked, information].some(
    (question) => isObject(question) && question['state'] === 'pending',
  )
  return {
    state,
    // A hold can clear on its own. An answer also leaves the run waiting
    // until the worker wakes up. Only a pending request needs a person.
    settled: state === 'waiting' ? pending : state !== 'queued' && state !== 'running',
    ...(typeof reason === 'string' && /^[a-z_]{1,64}$/.test(reason) && { reason }),
  }
}

function refusal(reply: object) {
  const { code, message, trace } = isObject(reply) ? reply : {}
  return {
    code: typeof code === 'string' ? code : 'unavailable',
    message: typeof message === 'string' ? message : 'The server refused this request.',
    ...(typeof trace === 'string' && { trace }),
  }
}

function fail(code: string, message: string, details: object = {}) {
  console.error(line({ ok: false, code, message, ...details }))
  process.exitCode = code === 'interrupted' ? 130 : 1
}

export async function wait(
  call: Call,
  input: unknown,
  flags: { timeout?: string | undefined; limit?: string | undefined },
) {
  const { timeout = String(defaultSeconds), limit } = flags
  if (
    !/^[1-9][0-9]{0,3}$/.test(timeout) ||
    Number(timeout) > maxSeconds ||
    (limit !== undefined && !['read', 'write', 'external'].includes(limit))
  )
    return fail('usage', waitUsage)
  const run = isObject(input) && Object.keys(input).length === 1 ? input['run'] : undefined
  if (typeof run !== 'string' || !uuid.test(run))
    return fail('invalid_input', 'Use --input with one lowercase run ID: {"run":"UUID"}.')

  const next = `Inspect it with: dipper run show --input '{"run":"${run}"}'`
  const cancel = new AbortController()
  let ended: 'timeout' | 'interrupted' | undefined
  const end = (why: 'timeout' | 'interrupted') => {
    ended ??= why
    cancel.abort()
  }
  const interrupt = () => end('interrupted')
  process.once('SIGINT', interrupt)
  const deadline = setTimeout(() => end('timeout'), Number(timeout) * 1000)
  let last: State | null = null
  let reason: string | null = null
  try {
    for (let delay = firstDelay; ; delay = Math.min(delay * 2, maxDelay)) {
      const { ok, reply } = await call(
        'run.show',
        { run },
        { limit: 'read', signal: cancel.signal },
      )
      if (!ok) {
        const { code, message, trace } = refusal(reply)
        return fail(code, message, {
          ...(trace && { trace }),
          run,
          last_state: last,
          last_reason: reason,
        })
      }
      const { settled, ...now } = observe(reply, run)
      last = now.state
      reason = now.reason ?? null
      if (settled) {
        console.log(line({ ok: true, result: { run, ...now }, next }))
        if (now.state !== 'succeeded') process.exitCode = 1
        return
      }
      await sleep(delay, undefined, { signal: cancel.signal })
    }
  } catch {
    const details = { run, last_state: last, last_reason: reason, next }
    if (ended === 'timeout')
      return fail('timeout', 'Stopped waiting. The run was not canceled.', details)
    if (ended === 'interrupted')
      return fail('interrupted', 'Stopped waiting. The run was not canceled.', details)
    // A lost or unreadable reply says nothing about the run.
    return fail('disconnected', 'No usable answer from the server. The run may continue.', details)
  } finally {
    clearTimeout(deadline)
    process.removeListener('SIGINT', interrupt)
  }
}
