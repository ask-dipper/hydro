/**
 * Keeps runs and agent turns moving across waits, failures and restarts. This is the only code that
 * uses DBOS. See docs/architecture/tool-stack.md#runs.
 */
import { DBOS } from '@dbos-inc/dbos-sdk'

/**
 * `wakeAt` is in epoch milliseconds. Without it, the run or turn waits for a wake. A turn returns `0`
 * to take its next step immediately.
 */
export type Progress = { done: true } | { done: false; wakeAt?: number }

/**
 * Moves one run or turn forward from its saved state. It can repeat after a crash, so repeating must
 * be safe. If it throws, it is tried again later. The error is neither logged nor stored here,
 * because it may hold private data, so report it before throwing.
 */
export type Advance = (id: string) => Promise<Progress>

export interface Durable {
  /** Starts a run. Repeating this is harmless, even after the run has finished. */
  start(id: string): Promise<void>
  /** Has a started run look again. Repeating the same `deliveryId` for a run is harmless. */
  wake(id: string, deliveryId: string): Promise<void>
  /** Starts an agent turn, like `start`. Refused if `launch` was not given `turn`. */
  startTurn(id: string): Promise<void>
  /** Has a started turn look again, like `wake`. Runs and turns never share deliveries. */
  wakeTurn(id: string, deliveryId: string): Promise<void>
  /**
   * Waits for calls already under way, including `advance` and `turn`, then disconnects. Unfinished
   * runs and turns resume on the next launch. DBOS retries through a database outage, so this can
   * wait as long as one lasts. Exit the process afterwards, since DBOS timers can keep it alive for
   * 10 more seconds.
   */
  stop(): Promise<void>
}

const APP = 'dipper'
const WAKE = 'wake'
/** A run or turn also looks again this often, in case its state changed and nothing woke it. */
const IDLE_SECONDS = 86_400
const MAX_RETRY_SECONDS = 300
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i
const DELIVERY_ID = /^[\w-]{1,64}$/

/** Also the DBOS workflow name and the start of its workflow IDs, so these never change. */
type Kind = 'run' | 'turn'

interface Host {
  advance: Record<Kind, Advance | undefined>
  underWay: Set<Promise<unknown>>
  stopping: boolean
}
// DBOS is a single instance per process, and registers its workflows before it launches.
let host: Host | undefined

const workflowId = (kind: Kind, id: string) => {
  if (!UUID.test(id)) throw new Error(`A ${kind} ID must be a UUID`)
  return `${kind}-${id.toLowerCase()}`
}

type Step = Progress | { failed: true }

/** Records a call until it settles, so `stop` can wait for it. */
async function track<T>(current: Host, call: Promise<T>): Promise<T> {
  current.underWay.add(call)
  try {
    return await call
  } finally {
    current.underWay.delete(call)
  }
}

/** Never throws, since DBOS would store the error's text and end the workflow. */
async function attempt(current: Host, advance: Advance, id: string): Promise<Step> {
  if (current.stopping) return { failed: true }
  try {
    const progress = await track(current, advance(id))
    if (progress.done) return { done: true }
    if (progress.wakeAt === undefined) return { done: false }
    return Number.isFinite(progress.wakeAt)
      ? { done: false, wakeAt: progress.wakeAt }
      : { failed: true }
  } catch {
    return { failed: true }
  }
}

/**
 * DBOS replays this from its saved steps after a restart, so runs and turns that began on an older
 * release must see the same steps in the same order. Put any added, removed or reordered step behind
 * `if (await DBOS.patch('name'))`, and keep the old path until everything that began on it is done.
 */
async function loop(current: Host, advance: Advance, id: string): Promise<void> {
  let failures = 0
  for (;;) {
    const step = await DBOS.runStep(() => attempt(current, advance, id), { name: 'advance' })
    if ('failed' in step) {
      const timeoutSeconds = Math.min(2 ** Math.min(failures++, 10), MAX_RETRY_SECONDS)
      await DBOS.recv(WAKE, { timeoutSeconds })
      continue
    }
    failures = 0
    if (step.done) return
    // DBOS stores wakes, so one that arrives while `advance` is running is received here. A deadline
    // that has passed takes a stored wake if there is one, and never waits.
    await DBOS.recv(
      WAKE,
      step.wakeAt === undefined
        ? { timeoutSeconds: IDLE_SECONDS }
        : { deadlineEpochMS: step.wakeAt },
    )
  }
}

const register = (kind: Kind, label: string) =>
  DBOS.registerWorkflow(
    async (id: string) => {
      // Kept throughout, so work left over from before a stop never uses a later launch.
      const current = host
      try {
        const advance = current?.advance[kind]
        if (current && advance) await loop(current, advance, id)
        else throw new Error('Nothing can advance this')
      } catch {
        // Either this launch has no callback for it, or DBOS itself failed: shutdown, a database
        // error or a missing patch. Rethrowing would mark it as failed for good, and returning would
        // mark it as done. Pausing leaves it for the next launch to resume.
        if (current && !current.stopping)
          process.emitWarning(
            `${label} ${id} is paused until the server restarts`,
            'DurableWarning',
          )
        await new Promise<never>(() => {})
      }
    },
    // By default, DBOS gives up after 100 restarts, even on a workflow that was only waiting.
    { name: kind, maxRecoveryAttempts: Number.MAX_SAFE_INTEGER },
  )
const workflows = { run: register('run', 'Run'), turn: register('turn', 'Turn') }

/** Database errors can name hosts, users and values, so only the error's code is passed on. */
function failure(message: string, error: unknown): Error {
  // DBOS keeps the original error in `error` rather than `cause`.
  const original = error instanceof Error && 'error' in error ? error.error : error
  if (original instanceof Error && 'code' in original && /^\w{1,40}$/.test(String(original.code)))
    return new Error(`${message} (${String(original.code)})`)
  return new Error(message)
}

const ignore = () => {}

/**
 * Resumes unfinished runs and turns, so `advance` and `turn` can be called before this returns.
 * Without `turn`, unfinished turns stay paused. Only one process may do this at a time for a
 * database, and the caller must make sure of that.
 */
export async function launch(url: string, advance: Advance, turn?: Advance): Promise<Durable> {
  if (host) throw new Error('Durable runs are already launched in this process')
  const current: Host = { advance: { run: advance, turn }, underWay: new Set(), stopping: false }
  host = current

  const shutdown = async () => {
    current.stopping = true
    try {
      // DBOS would leave a start or wake that is waiting for a connection unsettled forever.
      await Promise.allSettled(current.underWay)
      await DBOS.shutdown()
    } finally {
      host = undefined
    }
  }

  try {
    DBOS.setConfig({
      name: APP,
      systemDatabaseUrl: url,
      // Both are fixed on purpose. DBOS only resumes runs whose version and executor match its own.
      applicationVersion: APP,
      executorID: APP,
      enableOTLP: false,
      tracingEnabled: false,
      // DBOS logs include error text and stack traces.
      logger: { info: ignore, debug: ignore, warn: ignore, error: ignore },
    })
    await DBOS.launch()
  } catch (error) {
    await shutdown().catch(ignore)
    throw failure('Could not launch durable runs', error)
  }

  const ensureRunning = () => {
    if (current.stopping) throw new Error('Durable runs are stopped')
  }
  const start = async (kind: Kind, id: string) => {
    ensureRunning()
    const workflowID = workflowId(kind, id)
    if (!current.advance[kind]) throw new Error(`This launch cannot advance a ${kind}`)
    try {
      await track(current, DBOS.startWorkflow(workflows[kind], { workflowID })(id))
    } catch (error) {
      throw failure(`Could not start the ${kind}`, error)
    }
  }
  const wake = async (kind: Kind, id: string, deliveryId: string) => {
    ensureRunning()
    const workflowID = workflowId(kind, id)
    // DBOS would treat an empty ID as no ID and deliver every repeat.
    if (!DELIVERY_ID.test(deliveryId)) throw new Error('The delivery ID is not valid')
    try {
      await track(current, DBOS.send(workflowID, true, WAKE, deliveryId))
    } catch (error) {
      throw failure(`Could not wake the ${kind}`, error)
    }
  }
  let stopped: Promise<void> | undefined
  return {
    start: (id) => start('run', id),
    wake: (id, deliveryId) => wake('run', id, deliveryId),
    startTurn: (id) => start('turn', id),
    wakeTurn: (id, deliveryId) => wake('turn', id, deliveryId),
    stop() {
      stopped ??= shutdown().catch((error: unknown) => {
        throw failure('Could not stop durable runs cleanly', error)
      })
      return stopped
    },
  }
}
