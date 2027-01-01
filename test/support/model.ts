import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { text } from 'node:stream/consumers'

type Provider = 'openai' | 'anthropic'

export type Answer = {
  text: string
  /** `args` that are not an object arrive as they would from a model that made a mistake. */
  calls?: { id: string; name: string; args: unknown }[]
  /** Pauses halfway through the text, before any calls, until `release`. */
  hold?: boolean
}

export type Scripted = {
  /** For `node --import`. Use it only with this fixture's test server. */
  preload: string
  models: Record<string, { provider: string; model: string; apiKey: string }>
  /** Every body received, in order. They hold whole conversations, so don't log them. */
  requests: unknown[]
  /** Queues an answer. Each request uses one up, even if it is cut off. Without one it gets a 500. */
  next(answer: Answer): void
  /** Finishes every answer paused so far. A request is in `requests` once it can be released. */
  release(): void
  /** Cuts any open connections, including paused ones. Safe to call repeatedly. */
  close(): Promise<void>
}

/** What `intercept-model.ts` reads from its own address. */
export type Interception = {
  models: Scripted['models']
  /** The only provider address that is answered. Every other outside address fails. */
  from: string
  to: string
  header: { name: string; value: string }
}

/** Private reasoning in every reply. It must be sent back unchanged, but never shown to anyone. */
export const reasoning = 'fixture-private-reasoning'

const wires = {
  openai: {
    model: 'gpt-6.1-sol',
    from: 'https://api.openai.com/v1/responses',
    key: 'sk-fixture-',
    header: (key: string) => ({ name: 'authorization', value: `Bearer ${key}` }),
    events: openai,
  },
  anthropic: {
    model: 'claude-opus-5-5',
    from: 'https://api.anthropic.com/v1/messages?beta=true',
    key: 'sk-ant-fixture-',
    header: (key: string) => ({ name: 'x-api-key', value: key }),
    events: anthropic,
  },
}

/** Starts a fake AI provider, reachable only from this machine, that gives scripted answers. */
export async function scripted(provider: Provider): Promise<Scripted> {
  const wire = wires[provider]
  const apiKey = wire.key + randomBytes(24).toString('hex')
  // Keeps other programs on this machine from using up the script.
  const path = '/' + randomBytes(24).toString('hex')
  const requests: unknown[] = []
  const answers: Answer[] = []
  let held: (() => void)[] = []

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    let body: unknown
    try {
      body = JSON.parse(await text(request))
    } catch {
      // The caller went away before finishing its request, or it did not come from a provider SDK.
      response.destroy()
      return
    }
    if (request.method !== 'POST' || request.url !== path) {
      response.writeHead(404, { connection: 'close' }).end()
      return
    }
    requests.push(body)
    const answer = answers.shift()
    if (!answer) {
      response.writeHead(500, { 'content-type': 'application/json', connection: 'close' })
      response.end('{"error":{"type":"unscripted","message":"No answer was scripted."}}')
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' })
    const { before, after } = wire.events(answer, requests.length, wire.model)
    const finish = () => {
      response.end(sse(after))
    }
    response.write(sse(before))
    if (answer.hold) held.push(finish)
    else finish()
  }

  const server = createServer((request, response) => {
    void handle(request, response)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('The model has no port.')

  const models = { default: { provider, model: wire.model, apiKey } }
  const interception: Interception = {
    models,
    from: wire.from,
    to: `http://127.0.0.1:${address.port}${path}`,
    header: wire.header(apiKey),
  }
  const preload = new URL('./intercept-model.ts', import.meta.url)
  preload.search = new URLSearchParams({ with: JSON.stringify(interception) }).toString()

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

  return {
    preload: preload.href,
    models,
    requests,
    next(answer) {
      answers.push(answer)
    },
    release() {
      const waiting = held
      held = []
      for (const finish of waiting) finish()
    },
    close: () => (closing ??= stop()),
  }
}

type Event = { type: string; [key: string]: unknown }
type Events = { before: Event[]; after: Event[] }

const sse = (events: Event[]) =>
  events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')

/** By whole characters, so neither half ends in the middle of one. */
function halves(value: string): [string, string] {
  const characters = Array.from(value)
  const middle = Math.ceil(characters.length / 2)
  return [characters.slice(0, middle).join(''), characters.slice(middle).join('')]
}

// Both report the same usage: 20 new input tokens, 80 cached and 10 output.

function openai({ text: said, calls = [] }: Answer, turn: number): Events {
  const thought = {
    type: 'reasoning',
    id: `rs_${turn}`,
    summary: [],
    encrypted_content: `${reasoning}-${turn}`,
  }
  const message = { type: 'message', id: `msg_${turn}`, role: 'assistant' }
  const [first, second] = halves(said)
  const delta = (part: string) => ({
    type: 'response.output_text.delta',
    output_index: 1,
    content_index: 0,
    item_id: message.id,
    delta: part,
  })
  return {
    before: [
      { type: 'response.created', response: { id: `resp_${turn}`, status: 'in_progress' } },
      { type: 'response.output_item.added', output_index: 0, item: thought },
      { type: 'response.output_item.done', output_index: 0, item: thought },
      ...(said
        ? [
            {
              type: 'response.output_item.added',
              output_index: 1,
              item: { ...message, status: 'in_progress', content: [] },
            },
            delta(first),
          ]
        : []),
    ],
    after: [
      ...(said
        ? [
            delta(second),
            {
              type: 'response.output_item.done',
              output_index: 1,
              item: {
                ...message,
                status: 'completed',
                content: [{ type: 'output_text', text: said, annotations: [] }],
              },
            },
          ]
        : []),
      ...calls.flatMap(({ id, name, args }, at) => {
        const output_index = at + (said ? 2 : 1)
        const item = { type: 'function_call', id: `fc_${turn}_${at}`, call_id: id, name }
        const json = JSON.stringify(args)
        return [
          {
            type: 'response.output_item.added',
            output_index,
            item: { ...item, status: 'in_progress', arguments: '' },
          },
          ...halves(json).map((part) => ({
            type: 'response.function_call_arguments.delta',
            output_index,
            item_id: item.id,
            delta: part,
          })),
          {
            type: 'response.function_call_arguments.done',
            output_index,
            item_id: item.id,
            arguments: json,
          },
          {
            type: 'response.output_item.done',
            output_index,
            item: { ...item, status: 'completed', arguments: json },
          },
        ]
      }),
      {
        type: 'response.completed',
        response: {
          id: `resp_${turn}`,
          status: 'completed',
          output: [],
          usage: {
            input_tokens: 100,
            input_tokens_details: { cached_tokens: 80 },
            output_tokens: 10,
            total_tokens: 110,
          },
        },
      },
    ],
  }
}

function anthropic({ text: said, calls = [] }: Answer, turn: number, model: string): Events {
  const [first, second] = halves(said)
  const start = (index: number, block: object) => ({
    type: 'content_block_start',
    index,
    content_block: block,
  })
  const delta = (index: number, change: object) => ({
    type: 'content_block_delta',
    index,
    delta: change,
  })
  const stop = (index: number) => ({ type: 'content_block_stop', index })
  return {
    before: [
      {
        type: 'message_start',
        message: {
          id: `msg_${turn}`,
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: 15,
            cache_read_input_tokens: 80,
            cache_creation_input_tokens: 5,
            output_tokens: 1,
          },
        },
      },
      start(0, { type: 'thinking', thinking: '', signature: '' }),
      delta(0, { type: 'thinking_delta', thinking: reasoning }),
      delta(0, { type: 'signature_delta', signature: `${reasoning}-${turn}` }),
      stop(0),
      ...(said
        ? [start(1, { type: 'text', text: '' }), delta(1, { type: 'text_delta', text: first })]
        : []),
    ],
    after: [
      ...(said ? [delta(1, { type: 'text_delta', text: second }), stop(1)] : []),
      ...calls.flatMap(({ id, name, args }, at) => {
        const index = at + (said ? 2 : 1)
        return [
          start(index, { type: 'tool_use', id, name, input: {} }),
          ...halves(JSON.stringify(args)).map((part) =>
            delta(index, { type: 'input_json_delta', partial_json: part }),
          ),
          stop(index),
        ]
      }),
      {
        type: 'message_delta',
        delta: { stop_reason: calls.length > 0 ? 'tool_use' : 'end_turn', stop_sequence: null },
        usage: { output_tokens: 10 },
      },
      { type: 'message_stop' },
    ],
  }
}
