import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { text } from 'node:stream/consumers'
import { isDeepStrictEqual } from 'node:util'

/** A request that arrived in full. It says whether a credential was sent, never which one. */
export type Attempt = {
  method: string
  path: string
  authorized: boolean
  hasCredential: boolean
  key: string | null
  /** Null when empty. Text that is not JSON is kept as a string. */
  body: unknown
}

/** An effect that happened, whether or not the caller ever heard about it. */
export type Accepted = { id: string; key: string; action: string; body: unknown }

/**
 * What happens to the next request. `hold` and `drop` accept an action first, then delay the answer
 * until `release` or cut the connection. `refuse`, `fail` and a redirect accept nothing. A redirect
 * is a 307, which asks the caller to repeat the method and body, unless it names another status.
 */
export type Mode =
  | 'hold'
  | 'refuse'
  | 'drop'
  | 'fail'
  | 'wrong'
  | 'large'
  | { redirect: string; status?: number }

export type Shop = {
  origin: string
  /** Assign a new value to rotate it. The old one stops working at once. */
  token: string
  attempts: Attempt[]
  accepted: Accepted[]
  /** Used up by the next request to arrive, even an unauthorized one. */
  next(mode: Mode): void
  /** Answers every request held so far. */
  release(): void
  /** Cuts any open connections, including held ones. Safe to call repeatedly. */
  close(): Promise<void>
}

type Answer = { status: number; body: object }

const actionPath = /^\/actions\/([a-z][a-z0-9]*(?:_[a-z0-9]+)*)$/

/**
 * Starts a fake outside service, reachable only from this machine, that records what it was asked
 * and what it did. Each call is a separate account. With `deduplicate`, repeating a key returns the
 * first result, or 409 if the action or body differs. Without it, every request is a new effect.
 */
export async function shop({ deduplicate }: { deduplicate: boolean }): Promise<Shop> {
  const attempts: Attempt[] = []
  const accepted: Accepted[] = []
  let nextMode: Mode | undefined
  let held: (() => void)[] = []

  const perform = ({ method, path, key, body }: Attempt): Answer => {
    if (method === 'GET' && path === '/status') return { status: 200, body: { ok: true } }
    const action = actionPath.exec(path)?.[1]
    if (method !== 'POST' || action === undefined) {
      return { status: 404, body: { error: 'not_found' } }
    }
    if (!key || typeof body !== 'object' || body === null || Array.isArray(body)) {
      return { status: 400, body: { error: 'invalid_request' } }
    }
    const earlier = deduplicate ? accepted.find((entry) => entry.key === key) : undefined
    if (earlier !== undefined) {
      return earlier.action === action && isDeepStrictEqual(earlier.body, body)
        ? { status: 200, body: { id: earlier.id } }
        : { status: 409, body: { error: 'key_reused' } }
    }
    const id = randomUUID()
    accepted.push({ id, key, action, body })
    return { status: 200, body: { id } }
  }

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const mode = nextMode
    nextMode = undefined

    let content: string
    try {
      content = await text(request)
    } catch {
      // The caller went away before finishing its request, so there is nothing to act on.
      return
    }
    const { authorization, 'idempotency-key': key } = request.headers
    const attempt: Attempt = {
      method: request.method ?? '',
      path: request.url ?? '',
      authorized: authorization === `Bearer ${result.token}`,
      hasCredential: authorization !== undefined,
      key: typeof key === 'string' ? key : null,
      body: parse(content),
    }
    attempts.push(attempt)

    const answer = (status: number, body: object, headers: Record<string, string> = {}) => {
      // One request per connection, so a caller never reuses one that is about to close.
      response.writeHead(status, {
        'content-type': 'application/json',
        connection: 'close',
        ...headers,
      })
      response.end(JSON.stringify(body))
    }

    if (!attempt.authorized) {
      answer(401, { error: 'unauthorized' })
      return
    }
    if (mode === 'refuse') {
      answer(422, { refused: true })
      return
    }
    if (mode === 'wrong' || mode === 'large') {
      answer(200, mode === 'wrong' ? { ok: false } : { ok: true, padding: 'x'.repeat(8192) })
      return
    }
    if (mode === 'fail') {
      answer(503, { error: 'unavailable' })
      return
    }
    if (typeof mode === 'object') {
      answer(mode.status ?? 307, {}, { location: mode.redirect })
      return
    }

    const { status, body } = perform(attempt)
    if (mode === 'drop') {
      request.socket.destroy()
      return
    }
    if (mode === 'hold') {
      held.push(() => {
        answer(status, body)
      })
      return
    }
    answer(status, body)
  }

  const server = createServer((request, response) => {
    void handle(request, response)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('The shop has no port.')

  const stop = () =>
    new Promise<void>((resolve, reject) => {
      held = []
      server.close((error) => {
        if (error) reject(error)
        else resolve()
      })
      server.closeAllConnections()
    })
  let closing: Promise<void> | undefined

  const result: Shop = {
    origin: `http://127.0.0.1:${address.port}`,
    token: randomBytes(24).toString('hex'),
    attempts,
    accepted,
    next(mode) {
      nextMode = mode
    },
    release() {
      const waiting = held
      held = []
      for (const respond of waiting) respond()
    },
    close: () => (closing ??= stop()),
  }
  return result
}

function parse(content: string): unknown {
  if (content === '') return null
  try {
    return JSON.parse(content)
  } catch {
    return content
  }
}
