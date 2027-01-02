import { lookup } from 'node:dns/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { isIP } from 'node:net'
import { once } from 'node:events'
import { rm } from 'node:fs/promises'

export type EgressOutcome =
  | 'allowed'
  | 'host_not_allowed'
  | 'raw_ip_denied'
  | 'private_ip_denied'
  | 'redirect_not_allowed'
  | 'protocol_denied'
  | 'invalid_request'
  | 'upstream_error'

/** Safe metadata only: never records headers, full URLs/paths, query strings or bodies. */
export type EgressAttempt = {
  host: string
  method: string
  status: number | null
  outcome: EgressOutcome
  durationMs: number
}

export type EgressProxyOptions = {
  allowHosts: readonly string[]
  /** Listen on a Unix domain socket (mounted into a --network=none sandbox) or TCP loopback port. */
  listen: { socketPath: string } | { port: number; host?: string }
  /** Maximum redirects followed (each hop re-checked against allowHosts + DNS). Default: 3. */
  maxRedirects?: number
  /** Per-request timeout in ms. Default: 5000. */
  timeoutMs?: number
  /** Injectable DNS resolver for deterministic DNS-rebinding tests. */
  resolve?: (host: string) => Promise<string[]>
  /**
   * Test-only local transport override for an already-approved public hostname.
   * All hostname, raw-IP, private-IP, DNS-rebinding and redirect checks still run normally.
   */
  upstreamOverrides?: ReadonlyMap<string, string>
}

export type EgressProxy = {
  address: string
  attempts: EgressAttempt[]
  close(): Promise<void>
}

const hostnamePattern =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

function normalizeHost(raw: string): string | null {
  const host = raw.trim().toLowerCase().replace(/\.$/, '')
  if (!host || isIP(host) !== 0) return null
  return hostnamePattern.test(host) ? host : null
}

/**
 * Returns true for any loopback, private, link-local, metadata, multicast, carrier-grade NAT
 * or unspecified IPv4/IPv6 address (including IPv4-mapped IPv6 like ::ffff:127.0.0.1).
 */
export function isPrivateIp(raw: string): boolean {
  const ip = raw.trim().toLowerCase()
  const version = isIP(ip)
  if (version === 0) return true
  if (version === 4) {
    const parts = ip.split('.').map(Number)
    const [a, b] = parts
    if (a === undefined || b === undefined) return true
    if (a === 0) return true // 0.0.0.0/8
    if (a === 10) return true // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 (CGNAT)
    if (a === 127) return true // 127.0.0.0/8 (loopback)
    if (a === 169 && b === 254) return true // 169.254.0.0/16 (link-local & cloud metadata)
    if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
    if (a === 192 && b === 168) return true // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15 (benchmark)
    if (a >= 224) return true // multicast + reserved
    return false
  }
  // IPv6
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip)
  if (mapped?.[1]) return isPrivateIp(mapped[1])
  if (ip === '::' || ip === '::1') return true
  if (/^f[cd][0-9a-f]{2}:/.test(ip)) return true // fc00::/7 (unique local)
  if (/^fe[89ab][0-9a-f]:/.test(ip)) return true // fe80::/10 (link-local)
  if (ip.startsWith('ff')) return true // ff00::/8 (multicast)
  return false
}

async function defaultResolve(host: string): Promise<string[]> {
  const results = await lookup(host, { all: true, verbatim: true })
  return results.map((r) => r.address)
}

async function readBody(req: IncomingMessage, maxBytes = 1024 * 1024): Promise<Buffer> {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of req) {
    const buf =
      chunk instanceof Uint8Array
        ? chunk
        : typeof chunk === 'string'
          ? Buffer.from(chunk)
          : new Uint8Array(0)
    total += buf.byteLength
    if (total > maxBytes) throw new Error('Body too large')
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

/**
 * Host-side default-deny HTTP egress proxy. Enforces exact hostname allowlists, blocks raw IPs,
 * blocks private/loopback/metadata IPs (preventing DNS rebinding and SSRF), and re-validates
 * every redirect hop outside the sandbox.
 */
export async function startEgressProxy(options: EgressProxyOptions): Promise<EgressProxy> {
  const allowed = new Set<string>()
  for (const host of options.allowHosts) {
    const normalized = normalizeHost(host)
    if (!normalized) throw new Error(`Invalid allowHost: ${host}`)
    allowed.add(normalized)
  }
  const resolve = options.resolve ?? defaultResolve
  const maxRedirects = options.maxRedirects ?? 3
  const timeoutMs = options.timeoutMs ?? 5000
  const attempts: EgressAttempt[] = []

  async function validateTarget(
    rawUrl: string,
  ): Promise<
    { ok: true; url: URL; host: string } | { ok: false; outcome: EgressOutcome; host: string }
  > {
    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      return { ok: false, outcome: 'invalid_request', host: 'invalid' }
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      return { ok: false, outcome: 'protocol_denied', host: parsed.hostname || 'invalid' }
    const rawHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    if (isIP(rawHost) !== 0) return { ok: false, outcome: 'raw_ip_denied', host: rawHost }
    const host = normalizeHost(rawHost)
    if (!host || !allowed.has(host))
      return { ok: false, outcome: 'host_not_allowed', host: rawHost || 'invalid' }
    let ips: string[]
    try {
      ips = await resolve(host)
    } catch {
      return { ok: false, outcome: 'upstream_error', host }
    }
    if (ips.length === 0 || ips.some((ip) => isPrivateIp(ip)))
      return { ok: false, outcome: 'private_ip_denied', host }
    return { ok: true, url: parsed, host }
  }

  function reject(
    res: ServerResponse,
    status: number,
    outcome: EgressOutcome,
    host: string,
    method: string,
    start: number,
  ) {
    attempts.push({
      host,
      method,
      status,
      outcome,
      durationMs: Math.round(performance.now() - start),
    })
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: outcome }))
  }

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const start = performance.now()
    const method = req.method ?? 'GET'
    // Support standard proxy form (`GET http://host/path`) or `x-hydro-target` header over Unix socket.
    const targetHeader = req.headers['x-hydro-target']
    const rawTarget =
      typeof targetHeader === 'string'
        ? targetHeader
        : req.url && /^https?:\/\//i.test(req.url)
          ? req.url
          : null
    if (!rawTarget) {
      reject(res, 400, 'invalid_request', 'missing', method, start)
      return
    }
    let body: Buffer | undefined
    if (method !== 'GET' && method !== 'HEAD') {
      try {
        body = await readBody(req)
      } catch {
        reject(res, 413, 'invalid_request', 'body', method, start)
        return
      }
    }

    let currentUrl = rawTarget
    let lastHost = 'unknown'
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const check = await validateTarget(currentUrl)
      if (!check.ok) {
        const outcome =
          hop > 0 && check.outcome === 'host_not_allowed' ? 'redirect_not_allowed' : check.outcome
        reject(res, 403, outcome, check.host, method, start)
        return
      }
      lastHost = check.host
      const override = options.upstreamOverrides?.get(check.host)
      const fetchUrl = override
        ? new URL(check.url.pathname + check.url.search, override).toString()
        : check.url.toString()
      const headers = new Headers()
      const contentType = req.headers['content-type']
      if (typeof contentType === 'string') headers.set('content-type', contentType)
      const accept = req.headers['accept']
      if (typeof accept === 'string') headers.set('accept', accept)
      try {
        const upstream = await fetch(fetchUrl, {
          method: hop === 0 ? method : 'GET',
          headers,
          ...(hop === 0 && body && body.byteLength > 0 && { body: new Uint8Array(body) }),
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (upstream.status >= 300 && upstream.status < 400) {
          const location = upstream.headers.get('location')
          await upstream.body?.cancel()
          if (!location || hop === maxRedirects) {
            reject(res, 403, 'redirect_not_allowed', lastHost, method, start)
            return
          }
          currentUrl = new URL(location, check.url).toString()
          continue
        }
        const replyBuf = Buffer.from(await upstream.arrayBuffer())
        attempts.push({
          host: lastHost,
          method,
          status: upstream.status,
          outcome: 'allowed',
          durationMs: Math.round(performance.now() - start),
        })
        const outType = upstream.headers.get('content-type')
        res.writeHead(upstream.status, outType ? { 'content-type': outType } : undefined)
        res.end(replyBuf)
        return
      } catch {
        reject(res, 502, 'upstream_error', lastHost, method, start)
        return
      }
    }
    reject(res, 403, 'redirect_not_allowed', lastHost, method, start)
  }
  const server = createServer((req, res) => {
    void handle(req, res)
  })

  if ('socketPath' in options.listen) {
    await rm(options.listen.socketPath, { force: true })
    server.listen(options.listen.socketPath)
    await once(server, 'listening')
    const socketPath = options.listen.socketPath
    return {
      address: socketPath,
      attempts,
      async close() {
        server.closeAllConnections()
        await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
        await rm(socketPath, { force: true })
      },
    }
  }

  server.listen(options.listen.port, options.listen.host ?? '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('Proxy failed to bind TCP port')
  return {
    address: `http://${options.listen.host ?? '127.0.0.1'}:${addr.port}`,
    attempts,
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    },
  }
}
