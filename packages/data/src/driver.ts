import { tmpdir } from 'node:os'
import type { ConnectionOptions } from 'snowflake-sdk'

/** The parts of snowflake-sdk a session uses. Errors stay `unknown`, since they can hold data. */
export interface Statement {
  getColumns(): { getName(): string; getType(): string }[] | undefined
  getNumRows(): number
  streamRows(): AsyncIterable<unknown> & { destroy(): unknown }
  cancel(callback: (error: unknown) => void): void
}
export interface Connection {
  connect(callback: (error: unknown) => void): unknown
  execute(options: {
    sqlText: string
    binds: (string | number | boolean | null)[]
    parameters: Record<string, string | number>
    streamResult: true
    rowMode: 'array'
    fetchAsString: ['Number']
    complete: (error: unknown, statement: Statement) => void
  }): Statement
  destroy(callback: (error: unknown) => void): void
}
export interface Driver {
  createConnection(options: ConnectionOptions): Connection
}

const MAX_RETRIES = 3
const ignore = () => undefined

let driver: Promise<Driver> | undefined

/** Loads the SDK on first use. It is large, and most installations have no warehouse. */
export const loadDriver = () => (driver ??= load())

async function load(): Promise<Driver> {
  // Importing the SDK runs a native binary, probes cloud metadata addresses and signs in to AWS with
  // whatever credentials the host has. Only these variables, set before the import, prevent that.
  process.env['SNOWFLAKE_DISABLE_MINICORE'] = 'true'
  process.env['SNOWFLAKE_DISABLE_PLATFORM_DETECTION'] = 'true'
  process.env['SF_TELEMETRY_DISABLE_CONNECTION_SHAPE'] = 'true'
  // Importing it also creates this folder, in the home folder unless told otherwise.
  process.env['SF_OCSP_RESPONSE_CACHE_DIR'] = tmpdir()
  const { default: sdk } = await import('snowflake-sdk')
  sdk.configure({
    // The default logger writes account names and SQL to the console and to ./snowflake.log.
    logLevel: 'OFF',
    customLogger: { error: ignore, warn: ignore, info: ignore, debug: ignore, trace: ignore },
    useEnvProxy: false,
  })
  // The SDK has no setting for either of these, so this reaches the client it sends requests with.
  const { default: http } = await import('snowflake-sdk/dist/lib/http/axios_instance.js')
  http.default.interceptors.request.use((request) => {
    // A redirect would send the SQL, or the sign-in token, to a host nobody approved.
    request.maxRedirects = 0
    // The SDK resends a query for hours after an outage, even once its session is closed.
    request.snowflakeRetryConfig = { ...request.snowflakeRetryConfig, maxRetries: MAX_RETRIES }
    return request
  })
  return sdk
}
