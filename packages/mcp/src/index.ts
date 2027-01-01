import {
  createMcpHandler,
  isJsonContentType,
  isLegacyRequest,
  ProtocolError,
  ProtocolErrorCode,
  readRequestBody,
  Server,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server'

export type Tool = {
  name: string
  description: string
  inputSchema: { type: 'object'; [key: string]: unknown }
}
export type CallTool = (name: string, args: unknown) => Promise<{ ok: boolean; value: unknown }>

const MAX_BODY = 64 * 1024
// Everything else is refused here, so a new SDK feature cannot open a stream or a new effect.
const METHODS = new Set(['initialize', 'server/discover', 'ping', 'tools/list', 'tools/call'])

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function refuse(status: number, code: number, message: string, id: string | number | null = null) {
  return Response.json({ jsonrpc: '2.0', error: { code, message }, id }, { status })
}

const result = (ok: boolean, value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  isError: !ok,
})

type Refused = (name: string) => Promise<void>
function server(tools: readonly Tool[], call: CallTool, refused?: Refused) {
  const mcp = new Server({ name: 'dipper', version: '0.0.0' }, { capabilities: { tools: {} } })
  // Copy only the public fields. Callers may pass richer objects.
  mcp.setRequestHandler('tools/list', () => ({
    tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
  }))
  mcp.setRequestHandler('tools/call', async ({ params }) => {
    if (!tools.some(({ name }) => name === params.name)) {
      await refused?.(params.name)
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Unknown tool')
    }
    try {
      const { ok, value } = await call(params.name, params.arguments ?? {})
      return result(ok, value ?? null)
    } catch {
      // The effect may already have happened, so do not suggest that a retry is safe.
      const message = 'The call did not finish. Check whether it took effect before you try again.'
      return result(false, { message })
    }
  })
  return mcp
}

async function answer(request: Request, tools: readonly Tool[], call: CallTool, refused?: Refused) {
  if (request.method !== 'POST') {
    const response = refuse(405, -32000, 'Method not allowed')
    response.headers.set('allow', 'POST')
    return response
  }
  if (!isJsonContentType(request.headers.get('content-type')))
    return refuse(415, -32000, 'Content-Type must be application/json')
  const read = await readRequestBody(request, MAX_BODY)
  if (read.tooLarge) return refuse(413, -32000, 'Request too large')
  let body: unknown
  try {
    body = JSON.parse(read.text)
  } catch {
    return refuse(400, ProtocolErrorCode.ParseError, 'Parse error')
  }

  // One message per request. This also refuses batches and posted responses.
  if (!isRecord(body) || body['jsonrpc'] !== '2.0' || typeof body['method'] !== 'string')
    return refuse(400, ProtocolErrorCode.InvalidRequest, 'Send one JSON-RPC request')
  const { id, method } = body
  if (!Object.hasOwn(body, 'id')) {
    // Nothing here acts on a notification. Accept real ones and refuse a call that has no ID.
    if (method.startsWith('notifications/')) return new Response(null, { status: 202 })
    return refuse(400, ProtocolErrorCode.InvalidRequest, 'This method needs a request ID')
  }
  if (typeof id !== 'string' && (typeof id !== 'number' || !Number.isSafeInteger(id)))
    return refuse(400, ProtocolErrorCode.InvalidRequest, 'Invalid request ID')

  // Leave out the credentials, which the caller has already checked, and the abort signal. A
  // call that has started runs to its end, so the caller can always record the outcome.
  const headers = new Headers(request.headers)
  headers.delete('authorization')
  headers.delete('cookie')
  const forwarded = new Request(request.url, { method: 'POST', headers, body: read.text })
  const legacy = await isLegacyRequest(forwarded, body)
  // The 2025 protocol reports this as a JSON-RPC error on a successful HTTP response.
  if (!METHODS.has(method))
    return refuse(legacy ? 200 : 404, ProtocolErrorCode.MethodNotFound, 'Method not found', id)

  if (legacy) {
    const mcp = server(tools, call, refused)
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true })
    try {
      await mcp.connect(transport)
      return await transport.handleRequest(forwarded, { parsedBody: body })
    } finally {
      await mcp.close()
    }
  }
  // The empty logger silences a warning about progress messages, which this server never sends.
  const handler = createMcpHandler(() => server(tools, call, refused), {
    legacy: 'reject',
    responseMode: 'json',
    logger: {},
  })
  try {
    return await handler.fetch(forwarded, { parsedBody: body })
  } finally {
    await handler.close()
  }
}

/**
 * Answers one MCP request over stateless HTTP, for clients of the 2025 and 2026-07-28 protocols.
 * It checks no credentials: only call it for an authorized request, with the tools that caller
 * may see. `call` still has to authorize and validate each call, and decides what to disclose.
 * It resolves after `call` settles, even if the client disconnects.
 */
export async function serveMcp(
  request: Request,
  tools: readonly Tool[],
  call: CallTool,
  refused?: Refused,
): Promise<Response> {
  const response = await answer(request, tools, call, refused).catch(() =>
    refuse(500, ProtocolErrorCode.InternalError, 'Internal error'),
  )
  response.headers.set('cache-control', 'no-store')
  return response
}
