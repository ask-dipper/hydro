import { randomUUID } from 'node:crypto'
import { text } from 'node:stream/consumers'
import { setTimeout as sleep } from 'node:timers/promises'
import { ask } from './credentials.ts'

export const chatUsage = `dipper chat [--agent NAME] [--message TEXT|-] [--key KEY] [--effect-limit read|write|external] [--follow]
dipper chat --conversation ID [--message TEXT|-] [--key KEY] [--effect-limit read|write|external] [--follow]
  Without --conversation, start one with --agent (default helper). Without --message, use the terminal prompt or all of a pipe.
  With --conversation alone, show it and continue live. Add --message to correct the current turn or start the next one.
  Stops when an approval or run is needed, unless --follow. Ctrl+C stops watching, not the agent.
  Add --private-warehouse NAME with a message for a separate comparison on stdout. Do not pipe or log it.
  This separate read uses ALL channels the warehouse role sees. Never paste the private result into chat.
  Prints one JSON object per line: sent, event, partial (append), replace, reset (events follow again), state and private.`

export type ChatFlags = {
  agent?: string | undefined
  warehouse?: string | undefined
  conversation?: string | undefined
  message?: string | undefined
  key?: string | undefined
  limit?: string | undefined
  follow?: boolean | undefined
}

export type Call = (
  operation: string,
  input: unknown,
  options: { key?: string | undefined; limit?: string | undefined; signal: AbortSignal },
) => Promise<{ ok: boolean; reply: object }>

type Failure = { code: string; message: string; [detail: string]: unknown }
class Stop extends Error {
  readonly failure: Failure
  constructor(failure: Failure) {
    super(failure.message)
    this.failure = failure
  }
}

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const states = ['running', 'waiting', 'answered', 'failed', 'stopped']

/** Model text can hold terminal commands. JSON leaves DEL, C1 and direction overrides unescaped. */
export function line(value: unknown) {
  return JSON.stringify(value).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (found) =>
    Array.from(
      { length: found.length },
      (_, at) => '\\u' + found.charCodeAt(at).toString(16).padStart(4, '0'),
    ).join(''),
  )
}
const print = (value: unknown) => console.log(line(value))
const resume = (conversation: string) => 'dipper chat --conversation ' + conversation

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) throw new Error('Unexpected response')
  return { ...value }
}

function string(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Unexpected response')
  return value
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Unexpected response')
  return value
}

function snapshot(value: unknown) {
  const { turn, state, reason, events, partial, waiting } = fields(value)
  // Guessing about a state from a newer server could wait forever.
  if (!states.includes(string(state))) throw new Error('Unexpected response')
  return {
    turn: string(turn),
    state: string(state),
    reason: reason === null ? null : string(reason),
    events: list(events).map((event) => {
      const { turn, kind, text, run, change, private_request } = fields(event)
      return {
        turn: string(turn),
        kind: string(kind),
        text: string(text),
        ...(run !== undefined && { run: string(run) }),
        ...(change !== undefined && { change: string(change) }),
        ...(private_request !== undefined && { private_request: string(private_request) }),
      }
    }),
    partial: string(partial),
    waiting: list(waiting).map(string),
  }
}
type Snapshot = ReturnType<typeof snapshot>

function refusal(reply: object): Failure {
  const { code, message, trace } = fields(reply)
  return {
    code: typeof code === 'string' ? code : 'unavailable',
    message: typeof message === 'string' ? message : 'The server refused this request.',
    ...(typeof trace === 'string' && { trace }),
  }
}

function hint(conversation: string, state: string) {
  const again = resume(conversation)
  if (state === 'waiting') return 'Review dipper inbox list, then continue with: ' + again
  return 'Send the next message with: ' + again + ' --message -'
}

/** Print only what changed. `turn` skips history that came before a message just sent. */
function printer(conversation: string, turn: string | undefined) {
  let first = true
  let printed: string[] = []
  let partial = ''
  let partialTurn = ''
  let status = ''
  return (now: Snapshot) => {
    const events = now.events.map((event) => JSON.stringify(event))
    let from = printed.length
    if (first) {
      // If the turn is missing, repeating history is better than hiding it.
      from = Math.max(
        0,
        now.events.findIndex((event) => event.turn === turn),
      )
      first = false
    } else if (printed.some((event, at) => event !== events[at])) {
      // Erasure can change saved messages.
      print({ type: 'reset' })
      from = 0
      partial = ''
    }
    for (const event of now.events.slice(from)) {
      print({ type: 'event', ...event })
      if (event.kind === 'assistant') partial = ''
    }
    printed = events
    if (now.partial !== partial) {
      const grew = !partial || (now.turn === partialTurn && now.partial.startsWith(partial))
      print({
        type: grew ? 'partial' : 'replace',
        turn: now.turn,
        text: grew ? now.partial.slice(partial.length) : now.partial,
      })
      partial = now.partial
      partialTurn = now.turn
    }
    const { state, reason, waiting } = now
    const next = state === 'running' ? {} : { next: hint(conversation, state) }
    const latest = { type: 'state', conversation, turn: now.turn, state, reason, waiting, ...next }
    if (status !== JSON.stringify(latest)) print(latest)
    status = JSON.stringify(latest)
  }
}

async function send(call: Call, flags: ChatFlags, message: string, signal: AbortSignal) {
  const { agent = 'helper', conversation, limit } = flags
  const key = flags.key ?? randomUUID()
  // Print the key first. If this process dies, the send can still be repeated safely.
  console.error(line({ type: 'sending', key }))
  const unconfirmed = {
    key,
    next: 'Repeat the same command and message with this --key. It cannot send twice.',
  }
  try {
    const { ok, reply } = await call(
      conversation ? 'conversation.message' : 'conversation.start',
      {
        ...(conversation ? { conversation } : { agent }),
        message,
        ...(flags.warehouse && { include_position: true }),
      },
      { key, limit, signal },
    )
    if (!ok) {
      const failure = refusal(reply)
      throw new Stop(
        failure.code === 'unavailable' ? { ...failure, ...unconfirmed } : { ...failure, key },
      )
    }
    const sent = fields(fields(reply)['result'])
    const id = string(sent['conversation'])
    // The ID ends up in commands people paste.
    if (!uuid.test(id)) throw new Error('Unexpected response')
    const turn = string(sent['turn'])
    print({ type: 'sent', conversation: id, turn, key })
    return { conversation: id, turn, position: sent['position'] }
  } catch (error) {
    if (error instanceof Stop) throw error
    throw new Stop({
      code: signal.aborted ? 'interrupted' : 'unconfirmed',
      message: 'No confirmation arrived. The message may have been sent.',
      ...unconfirmed,
    })
  }
}

async function watch(
  call: Call,
  conversation: string,
  turn: string | undefined,
  follow: boolean,
  signal: AbortSignal,
) {
  const next = 'Continue with: ' + resume(conversation)
  const show = printer(conversation, turn)
  try {
    for (;;) {
      const { ok, reply } = await call(
        'conversation.show',
        { conversation },
        { limit: 'read', signal },
      )
      if (!ok) throw new Stop({ ...refusal(reply), next })
      const now = snapshot(fields(reply)['result'])
      show(now)
      if (now.state !== 'running' && !(follow && now.state === 'waiting')) return now
      await sleep(now.state === 'running' ? 300 : 2000, undefined, { signal })
    }
  } catch (error) {
    if (error instanceof Stop) throw error
    if (signal.aborted)
      throw new Stop({
        code: 'interrupted',
        message: 'Stopped watching. The agent keeps working.',
        next,
      })
    throw new Stop({
      code: 'disconnected',
      message: 'Lost the live view. Saved work is kept.',
      next,
    })
  }
}

// Terminal only. Neither the connection name nor the answer enters the
// conversation. A receipt for the just-submitted turn is the only trigger.
// On replay this is a new read, not a cache of an earlier answer.
async function openReport(
  call: Call,
  now: Snapshot,
  sent: Awaited<ReturnType<typeof send>> | undefined,
  connection: string,
  signal: AbortSignal,
) {
  const turn = sent?.turn
  const count = now.events.filter((e) => e.kind === 'person').length
  const last = now.events.findLastIndex((e) => e.kind === 'person')
  const matches = now.events
    .slice(last + 1)
    .filter((e) => e.kind === 'tool' && e.turn === turn && e.private_request !== undefined)
  const request = matches[0]?.private_request
  if (
    !turn ||
    now.turn !== turn ||
    count !== sent?.position ||
    now.events[last]?.turn !== turn ||
    matches.length !== 1 ||
    !request ||
    !uuid.test(request)
  )
    throw new Stop({
      code: 'no_plan',
      message:
        'Expected one private order comparison in this reply. Nothing was read from the warehouse.',
    })
  try {
    const { ok, reply } = await call(
      'warehouse.compare',
      { connection, request },
      { limit: 'read', signal },
    )
    if (!ok) throw new Stop(refusal(reply))
    print({
      type: 'private',
      request,
      trace: string(fields(reply)['trace']),
      result: fields(fields(reply)['result']),
    })
  } catch (error) {
    if (error instanceof Stop) throw error
    throw new Stop({
      code: signal.aborted ? 'interrupted' : 'disconnected',
      message: 'No private result received. The comparison may have run.',
    })
  }
}

async function compose(flags: ChatFlags) {
  if (flags.message !== undefined && flags.message !== '-') return flags.message
  if (flags.message === undefined && flags.conversation) return
  if (flags.message === undefined && process.stdin.isTTY)
    return ask('Message (one line, or pipe a longer one): ', process.stderr).catch(() => {
      throw new Stop({ code: 'interrupted', message: 'Nothing was sent.' })
    })
  return (await text(process.stdin)).replace(/\r?\n$/, '')
}

export async function chat(call: Call, flags: ChatFlags) {
  const { agent, conversation, key, limit, warehouse } = flags
  const cancel = new AbortController()
  const interrupt = () => cancel.abort()
  try {
    if (
      (conversation !== undefined && (agent !== undefined || !uuid.test(conversation))) ||
      (key !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(key)) ||
      (warehouse !== undefined && !/^[a-z][a-z0-9_]{0,62}$/.test(warehouse)) ||
      ((key !== undefined || warehouse !== undefined) &&
        conversation !== undefined &&
        flags.message === undefined) ||
      (limit !== undefined && !['read', 'write', 'external'].includes(limit))
    )
      throw new Stop({ code: 'usage', message: chatUsage })
    const message = await compose(flags)
    if (message?.trim() === '') throw new Stop({ code: 'usage', message: 'Write a message first.' })
    // Until here, Ctrl+C can just end the process because nothing was sent.
    process.once('SIGINT', interrupt)
    const sent = message === undefined ? undefined : await send(call, flags, message, cancel.signal)
    const id = sent?.conversation ?? conversation
    if (id === undefined) throw new Error('No conversation')
    const now = await watch(call, id, sent?.turn, flags.follow ?? false, cancel.signal)
    if (now.state === 'failed' || now.state === 'stopped') process.exitCode = 1
    else if (warehouse && now.state === 'answered')
      await openReport(call, now, sent, warehouse, cancel.signal)
    else if (warehouse && now.state === 'waiting')
      console.error(
        line({
          type: 'paused',
          message:
            'Waiting. The private read did not run. Use warehouse compare with the request ID after review.',
        }),
      )
  } catch (error) {
    if (!(error instanceof Stop)) throw error
    console.error(line({ ok: false, ...error.failure }))
    process.exitCode = error.failure.code === 'interrupted' ? 130 : 1
  } finally {
    process.removeListener('SIGINT', interrupt)
  }
}
