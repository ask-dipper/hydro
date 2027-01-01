// Runs in a child process that may not use the network. See driver.test.ts.
import { generateKeyPairSync } from 'node:crypto'
import { createRequire } from 'node:module'
import { Socket } from 'node:net'
import { openWarehouse, WarehouseError } from '../src/index.ts'

// Records where the SDK tries to connect. Node then refuses.
const dialed = new Set<string>()
const { connect } = Socket.prototype
Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
  dialed.add(/"host(?:name)?":"([^"]+)"/.exec(JSON.stringify(args, ['host']))?.[1] ?? 'unknown')
  Reflect.apply(connect, this, args)
  return this
}

const { cache } = createRequire(import.meta.resolve('snowflake-sdk'))
const loaded = () => Object.keys(cache).some((path) => path.includes('snowflake-sdk'))
const before = loaded()
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const result = await openWarehouse({
  host: 'dipper-test.snowflakecomputing.com',
  account: 'dipper-test',
  user: 'DIPPER',
  privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  role: 'READER',
  compute: 'APPS',
  queryTag: '7b0f4a0e-3c57-4f0e-9a53-0a4f1f6f2f11',
  deadlineMs: 10_000,
}).catch((error: unknown) => (error instanceof WarehouseError ? error.code : 'leaked'))

// The SDK's own client, with its last step replaced by one that counts requests and fails.
const { default: http } = await import('snowflake-sdk/dist/lib/http/axios_instance.js')
const redirects: unknown[] = []
await http.default
  .request({
    url: 'https://dipper-test.snowflakecomputing.com',
    useSnowflakeRetryMiddleware: true,
    snowflakeRetryConfig: { maxRetries: 10, sleepBase: 0, sleepCap: 0 },
    adapter: (request) => {
      redirects.push(request.maxRedirects)
      return Promise.reject(Object.assign(new Error('offline'), { config: request }))
    },
  })
  .catch(() => undefined)
const native = Object.keys(cache).some((path) => path.endsWith('.node'))
console.log(
  JSON.stringify({ before, after: loaded(), result, redirects, native, dialed: [...dialed] }),
)
