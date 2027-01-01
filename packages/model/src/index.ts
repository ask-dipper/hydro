// One call to one AI model. The caller owns the loop, history, budgets, retries and tools.
import type {
  Api,
  AssistantMessage,
  Context,
  Model as Entry,
  Provider,
} from '@earendil-works/pi-ai'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import { googleProvider } from '@earendil-works/pi-ai/providers/google'
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai'
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript'

export type Message =
  | { role: 'user'; text: string; timestamp: number }
  | { role: 'assistant'; reply: ModelReply }
  | { role: 'tool'; name: string; call: string; result: string; error: boolean; timestamp: number }

export type ModelRequest = {
  /** Helps the provider find its prompt cache. Sent to the provider. */
  sessionId: string
  system: string
  tools: readonly {
    name: string
    description: string
    inputSchema: { type: 'object'; [key: string]: unknown }
  }[]
  messages: readonly Message[]
}

export type ModelReply = {
  text: string
  /** `args` is null when the model's arguments were not a JSON object. Always validate it. */
  calls: { id: string; name: string; args: unknown }[]
  /** Needed to continue the conversation. Holds private reasoning, so never show or log it. */
  native: unknown
  /**
   * `input` excludes the `cached` tokens. `output` includes reasoning. `cost` is an estimate in US
   * dollars from list prices, or null when it is unknown.
   */
  usage: { input: number; cached: number; output: number; cost: number | null }
  model: string
  provider: string
}

export type Model = (
  request: ModelRequest,
  signal: AbortSignal,
  onText: (text: string) => void,
) => Promise<ModelReply>

const failures = {
  configuration: 'The AI provider is not configured correctly.',
  invalid: 'The conversation contains a saved reply that cannot be used.',
  authentication: 'The AI provider did not accept the credential.',
  limited: 'The AI provider is limiting requests.',
  unavailable: 'The AI provider could not be reached or is unavailable.',
  rejected: 'The AI provider rejected the request.',
  incomplete: 'The AI provider did not finish its reply.',
  aborted: 'The AI request was cancelled.',
}

/** Carries nothing the provider sent except token counts. */
export class ModelError extends Error {
  override name = 'ModelError'
  readonly code: keyof typeof failures
  /** What the failed call is known to have used. Null means unknown, not free. */
  readonly usage: ModelReply['usage'] | null
  constructor(code: keyof typeof failures, usage: ModelReply['usage'] | null = null) {
    super(failures[code])
    this.code = code
    this.usage = usage
  }
}

// `key` keeps out the subscription sign-in tokens pi-ai would otherwise accept in place of an API key.
// `env` lists what the provider's SDK reads by itself and we cannot override. These variables can log
// conversations, add headers, or change the account or endpoint.
const providers = new Map<string, { create: () => Provider; key: RegExp; env: string[] }>([
  [
    'openai',
    {
      create: openaiProvider,
      key: /^sk-/,
      env: ['OPENAI_LOG', 'OPENAI_CUSTOM_HEADERS', 'OPENAI_ORG_ID', 'OPENAI_PROJECT_ID'],
    },
  ],
  [
    'anthropic',
    {
      create: anthropicProvider,
      key: /^sk-ant-(?!oat)/,
      env: ['ANTHROPIC_LOG', 'ANTHROPIC_CUSTOM_HEADERS'],
    },
  ],
  [
    'google',
    {
      create: googleProvider,
      key: /./,
      env: ['GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GENAI_USE_ENTERPRISE'],
    },
  ],
])

/** Throws a `ModelError` straight away if the provider, model, key or environment is unsuitable. */
export function provider(options: { provider: string; model: string; apiKey: string }): Model {
  const { apiKey } = options
  const known = providers.get(options.provider)
  if (!known?.key.test(apiKey) || known.env.some((name) => process.env[name]))
    throw new ModelError('configuration')
  const service = known.create()
  const found = service.getModels().find((model) => model.id === options.model)
  if (!found) throw new ModelError('configuration')
  const entry = stateless(found)
  const { origin } = new URL(entry.baseUrl)

  return async (request, signal, onText) => {
    const context = normalizeContext(toContext(request))
    // Also stops the request if we leave early, for example because `onText` threw.
    const stop = new AbortController()
    let status: number | undefined
    const stream = service.streamSimple(entry, context, {
      apiKey,
      sessionId: request.sessionId,
      signal: AbortSignal.any([signal, stop.signal]),
      cacheRetention: 'short',
      // Also cap the serialized answer separately, because not every provider
      // can enforce an output-token limit.
      maxTokens: Math.min(entry.maxTokens, 4096),
      // OpenAI returns replayable reasoning only when an effort is set.
      ...(entry.reasoning && { reasoning: 'medium' }),
      // A repeated request can be charged twice, so the caller decides.
      maxRetries: 0,
      fetch: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input)
        if (url.origin !== origin) throw new Error('Unexpected host')
        // A redirect could carry the key and the conversation to another host.
        const response = await fetch(input, { ...init, redirect: 'error' })
        status = response.status
        return response
      },
    })
    try {
      for await (const event of stream) {
        if (event.type === 'text_delta') onText(event.delta)
        else if (event.type === 'error')
          throw new ModelError(
            signal.aborted ? 'aborted' : failure(status),
            usage(event.error, entry.cost),
          )
        else if (event.type === 'done') {
          // Text or a tool call cut off at the output limit must not pass as finished.
          if (event.reason !== 'stop' && event.reason !== 'toolUse')
            throw new ModelError('incomplete', usage(event.message, entry.cost))
          return toReply(event.message, entry.cost)
        }
      }
      throw new ModelError('incomplete')
    } finally {
      stop.abort()
    }
  }
}

/** Every request carries the whole conversation, and only the configured model may answer it. */
function stateless(model: Entry<Api>): Entry<Api> {
  // Effort is fixed for a conversation. A per-message marker moves if
  // someone corrects the request before the assistant finishes speaking.
  if (model.api === 'openai-responses')
    return { ...model, compat: { ...model.compat, supportsMidConvoEffort: false } }
  if (model.api !== 'anthropic-messages') return model
  const compat = {
    ...model.compat,
    supportsMidConvoEffort: false,
    supportsMessageThreads: false,
    allowedFallbackModels: [],
  }
  return { ...model, compat }
}

function failure(status: number | undefined): keyof typeof failures {
  if (status === undefined || status === 408 || status >= 500) return 'unavailable'
  if (status === 401 || status === 403) return 'authentication'
  if (status === 429) return 'limited'
  return status >= 400 ? 'rejected' : 'incomplete'
}

function toContext(request: ModelRequest): Context {
  return {
    systemPrompt: request.system,
    tools: request.tools.map(({ name, description, inputSchema }) => ({
      name,
      description,
      parameters: inputSchema,
    })),
    messages: request.messages.map((message) => {
      switch (message.role) {
        case 'user':
          return { role: 'user', content: message.text, timestamp: message.timestamp }
        case 'assistant':
          return fromNative(message.reply.native)
        case 'tool':
          return {
            role: 'toolResult',
            toolCallId: message.call,
            toolName: message.name,
            content: [{ type: 'text', text: message.result }],
            isError: message.error,
            timestamp: message.timestamp,
          }
      }
    }),
  }
}

function toReply(message: AssistantMessage, price: Entry<Api>['cost']): ModelReply {
  return {
    text: message.content.map((block) => (block.type === 'text' ? block.text : '')).join(''),
    calls: message.content
      .filter((block) => block.type === 'toolCall')
      .map(({ id, name, arguments: args, argumentsError }) => ({
        id,
        name,
        // pi-ai reports unusable arguments as {}, which a tool without required fields would accept.
        args: argumentsError === undefined ? args : null,
      })),
    // Text, because a `jsonb` column reorders keys, which would change the request and miss the cache.
    native: JSON.stringify(message),
    usage: usage(message, price) ?? { input: 0, cached: 0, output: 0, cost: null },
    model: message.model,
    provider: message.provider,
  }
}

/** Null when the provider reported nothing. */
function usage({ usage: used }: AssistantMessage, price: Entry<Api>['cost']) {
  const input = used.input + used.cacheWrite
  if (input + used.cacheRead + used.output === 0) return null
  return {
    input,
    cached: used.cacheRead,
    output: used.output,
    cost: price.input + price.output > 0 ? used.cost.total : null,
  }
}

function fromNative(native: unknown): AssistantMessage {
  try {
    const message: unknown = typeof native === 'string' ? JSON.parse(native) : null
    if (isAssistantMessage(message)) return message
  } catch {
    // Not ours. Reported below without its content.
  }
  throw new ModelError('invalid')
}

function isAssistantMessage(value: unknown): value is AssistantMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    'role' in value &&
    value.role === 'assistant' &&
    'content' in value &&
    Array.isArray(value.content)
  )
}
