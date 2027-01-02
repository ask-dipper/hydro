import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { isPrivateIp, startEgressProxy } from '../src/egress.ts'

test('isPrivateIp blocks loopback, RFC1918, CGNAT, metadata, IPv6 local and IPv4-mapped private IPs', () => {
  for (const blocked of [
    '127.0.0.1',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    'not-an-ip',
  ])
    assert.equal(isPrivateIp(blocked), true, `expected ${blocked} to be private`)

  for (const pub of ['93.184.216.34', '1.1.1.1', '8.8.8.8', '2606:2800:220:1:248:1893:25c8:1946'])
    assert.equal(isPrivateIp(pub), false, `expected ${pub} to be public`)
})

test('egress proxy allows approved host and blocks unapproved host, redirect, raw IP, metadata IP and DNS rebinding', async (t) => {
  // Local upstream server simulating an approved API.
  const upstream = createServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
      return
    }
    if (req.url === '/redirect-evil') {
      res.writeHead(302, { location: 'http://evil.example.com/steal' })
      res.end()
      return
    }
    if (req.url === '/redirect-metadata') {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' })
      res.end()
      return
    }
    if (req.url === '/redirect-ok') {
      res.writeHead(302, { location: '/ok' })
      res.end()
      return
    }
    res.writeHead(404)
    res.end()
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(() => new Promise<void>((r) => upstream.close(() => r())))
  const addr = upstream.address()
  assert.ok(addr && typeof addr !== 'string')
  const upstreamOrigin = `http://127.0.0.1:${addr.port}`

  let dnsIps = ['93.184.216.34']
  const proxy = await startEgressProxy({
    allowHosts: ['api.approved.test'],
    listen: { port: 0 },
    resolve: async () => dnsIps,
    upstreamOverrides: new Map([['api.approved.test', upstreamOrigin]]),
  })
  t.after(() => proxy.close())

  const callProxy = (target: string) =>
    fetch(proxy.address, { headers: { 'x-hydro-target': target } })

  // 1. Approved host succeeds.
  const ok = await callProxy('http://api.approved.test/ok')
  assert.equal(ok.status, 200)
  assert.deepEqual(await ok.json(), { ok: true })

  // 2. Same-host redirect succeeds.
  const okRedir = await callProxy('http://api.approved.test/redirect-ok')
  assert.equal(okRedir.status, 200)
  assert.deepEqual(await okRedir.json(), { ok: true })

  // 3. Unapproved host is blocked.
  const unapproved = await callProxy('http://evil.example.com/secret')
  assert.equal(unapproved.status, 403)
  assert.deepEqual(await unapproved.json(), { error: 'host_not_allowed' })

  // 4. Redirect to unapproved host is blocked.
  const badRedir = await callProxy('http://api.approved.test/redirect-evil')
  assert.equal(badRedir.status, 403)
  assert.deepEqual(await badRedir.json(), { error: 'redirect_not_allowed' })

  // 5. Redirect to metadata IP is blocked.
  const metaRedir = await callProxy('http://api.approved.test/redirect-metadata')
  assert.equal(metaRedir.status, 403)
  assert.deepEqual(await metaRedir.json(), { error: 'raw_ip_denied' })

  // 6. Direct raw IP and metadata IP are blocked.
  const rawIp = await callProxy('http://93.184.216.34/')
  assert.equal(rawIp.status, 403)
  assert.deepEqual(await rawIp.json(), { error: 'raw_ip_denied' })

  const metadata = await callProxy('http://169.254.169.254/latest/meta-data/')
  assert.equal(metadata.status, 403)
  assert.deepEqual(await metadata.json(), { error: 'raw_ip_denied' })

  // 7. DNS rebinding: approved host suddenly resolves to metadata or loopback IP -> blocked!
  dnsIps = ['169.254.169.254']
  const rebindMeta = await callProxy('http://api.approved.test/ok')
  assert.equal(rebindMeta.status, 403)
  assert.deepEqual(await rebindMeta.json(), { error: 'private_ip_denied' })

  dnsIps = ['::ffff:127.0.0.1']
  const rebindLoopback = await callProxy('http://api.approved.test/ok')
  assert.equal(rebindLoopback.status, 403)
  assert.deepEqual(await rebindLoopback.json(), { error: 'private_ip_denied' })

  // 8. Safe metadata only: attempts log host/outcome/status, never paths/query/headers.
  assert.equal(proxy.attempts.length, 9)
  assert.ok(!JSON.stringify(proxy.attempts).includes('/secret'))
  assert.ok(!JSON.stringify(proxy.attempts).includes('meta-data'))
})
