import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

export type Protocol = '2025' | '2026'

/**
 * Connects the official MCP client with a bearer credential. It only talks to the loopback
 * origin of `url` and never follows a redirect, so a test cannot send its credential elsewhere.
 */
export async function connect(url: string, bearer: string, protocol: Protocol = '2026') {
  const endpoint = new URL(url)
  if (endpoint.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(endpoint.hostname))
    throw new Error('The MCP test client only connects to a loopback address')
  const client = new Client(
    { name: 'dipper-test', version: '0.0.0' },
    { versionNegotiation: { mode: protocol === '2025' ? 'legacy' : { pin: '2026-07-28' } } },
  )
  const transport = new StreamableHTTPClientTransport(endpoint, {
    async fetch(target, init) {
      if (new URL(target).origin !== endpoint.origin)
        throw new Error('The MCP test client refused another origin')
      const headers = new Headers(init?.headers)
      headers.set('authorization', 'Bearer ' + bearer)
      return fetch(target, { ...init, headers, redirect: 'error' })
    },
  })
  try {
    await client.connect(transport)
  } catch (error) {
    await client.close()
    throw error
  }
  return {
    async listTools() {
      return (await client.listTools()).tools
    },
    async callTool(name: string, args: Record<string, unknown> = {}) {
      const result = await client.callTool({ name, arguments: args })
      const [content] = result.content
      if (result.content.length !== 1 || content?.type !== 'text')
        throw new Error('Expected one text result')
      const value: unknown = JSON.parse(content.text)
      return { ok: result.isError !== true, value }
    },
    close: () => client.close(),
  }
}
