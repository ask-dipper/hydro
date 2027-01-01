import { Agent, request, type IncomingMessage } from 'node:http'
import { json } from 'node:stream/consumers'

// Chat polls, so keep one connection. Pass an empty proxy environment
// explicitly. With --use-env-proxy even a loopback request could otherwise
// send a password or a signed session to another machine.
const agent = new Agent({ keepAlive: true, maxSockets: 1, proxyEnv: {} })
const redirects = [301, 302, 303, 307, 308]
// As `fetch` does, so a trailing newline in a --key value is not an invalid header.
const trim = (value: string) => value.replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, '')

/**
 * POST JSON and read a JSON reply. Loads faster than `fetch`, which matters because most commands
 * send one request. Failures say nothing about the request or reply, which can hold credentials.
 */
export async function post(
  url: string,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
): Promise<{ ok: boolean; reply: unknown }> {
  try {
    signal.throwIfAborted()
    const trimmed = Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [name, trim(value)]),
    )
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      request(url, { method: 'POST', agent, signal, headers: trimmed }, resolve)
        .on('error', reject)
        .end(body)
    })
    const status = response.statusCode ?? 0
    if (redirects.includes(status)) {
      response.destroy()
      throw new Error('Redirected')
    }
    return { ok: status >= 200 && status < 300, reply: await json(response) }
  } catch {
    throw new Error('Request failed')
  }
}
