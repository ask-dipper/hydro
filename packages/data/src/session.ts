import { createPrivateKey } from 'node:crypto'
import type { Connection, Driver, Statement } from './driver.ts'

export interface WarehouseOptions {
  /** The approved address, such as `myorg-prod.snowflakecomputing.com`. */
  host: string
  /** The first part of `host`: `myorg-prod`, or an account locator. */
  account: string
  user: string
  /** An unencrypted RSA private key in PEM format. */
  privateKey: string
  role: string
  /** The Snowflake compute that runs queries. Snowflake calls it a warehouse. */
  compute: string
  /** The run or conversation ID, which ties the cost to its cause. */
  queryTag: string
  /** Time allowed for the whole session, from sign-in to the last row. */
  deadlineMs: number
  /** Stops the session early. */
  signal?: AbortSignal
}

/** Pass an integer too large for a JavaScript number as a string. */
export type Bind = string | number | boolean | null
/** Numbers arrive as strings, exactly as Snowflake sent them. */
export type Cell = string | boolean | null

export interface Query {
  /**
   * One SELECT written by the platform, with `?` for each value. Never build it from a person's or an
   * agent's text. The role is what keeps it read-only, not this package.
   */
  sql: string
  binds?: readonly Bind[]
  /** A result with more rows than this fails. It is never cut short. */
  maxRows: number
}
export interface QueryResult {
  columns: string[]
  /** Cells in column order, so two columns may share a name. */
  rows: Cell[][]
}

/**
 * Runs any single fixed statement the platform wrote, including one that writes. Callers must allow
 * only the statements they own, and never PUT or GET, which make the driver transfer local files.
 * Internal: the package exports only `WarehouseSession`, which refuses all but a SELECT.
 */
export interface Runner {
  run(statement: Query): Promise<QueryResult>
  close(): Promise<boolean>
}

export interface WarehouseSession {
  /** Runs one query at a time. */
  query(query: Query): Promise<QueryResult>
  /**
   * Cancels a running query and signs out. False means Snowflake did not confirm within a few
   * seconds, so a query may run on until its own timeout. Safe to repeat.
   */
  close(): Promise<boolean>
}

const MESSAGES = {
  invalid_request: 'The warehouse request is not valid',
  driver_failed: 'The Snowflake driver could not be loaded',
  unavailable: 'Snowflake could not be reached',
  sign_in_refused: 'Snowflake refused the sign-in',
  wrong_session:
    'Snowflake opened a session with a different account, user, role, compute or database',
  query_failed: 'Snowflake could not complete the query',
  result_too_large: 'The result is larger than the limit',
  unsupported_result: 'The result has a column type that must be cast to text in the query',
  deadline: 'The warehouse session ran out of time',
  cancelled: 'The warehouse session was cancelled',
  closed: 'The warehouse session is closed',
}
export type WarehouseErrorCode = keyof typeof MESSAGES

/** Safe to log. It never carries the driver's error, which can hold SQL, rows and account names. */
export class WarehouseError extends Error {
  override name = 'WarehouseError'
  readonly code: WarehouseErrorCode
  /** Snowflake's error number, when it gave one. */
  readonly snowflakeCode: string | undefined

  constructor(code: WarehouseErrorCode, driverError?: unknown) {
    super(MESSAGES[code])
    this.code = code
    this.snowflakeCode = errorNumber(driverError)
  }
}

function errorNumber(error: unknown) {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  const code = String(error.code)
  return /^\d{1,8}$/.test(code) ? code : undefined
}

/** Names the failure, unless the network was to blame. */
function driverFailure(code: WarehouseErrorCode, driverError: unknown) {
  const failure = new WarehouseError(code, driverError)
  return NETWORK_CODES.has(failure.snowflakeCode ?? '')
    ? new WarehouseError('unavailable', driverError)
    : failure
}

const MAX_DEADLINE_MS = 600_000
const MAX_ROWS = 10_000
const MAX_CHARACTERS = 8_000_000
/** How long to wait for Snowflake to confirm each of a cancel and a sign-out. */
const CONFIRM_MS = 3_000

const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i
const HOST = /^[a-z\d][a-z\d_-]*(\.[a-z\d][a-z\d-]*)*\.snowflakecomputing\.com$/
const ACCOUNT = /^[a-z\d][\w-]*$/i
const USER = /^[\w.@+-]{1,255}$/
/** Names that need no quotes. Snowflake stores them in upper case. */
const NAME = /^[a-z_][\w$]{0,254}$/i
/** The driver treats PUT and GET as transfers of local files, so nothing but a query may run. */
const SELECT = /^\s*(select|with)\b/i
/** The SDK's codes for a failed connection and a failed HTTP request. */
const NETWORK_CODES = new Set(['401001', '401002'])
/** Dates, times and semi-structured values depend on session settings or the driver's parsers. */
const CELL_TYPES = new Set(['fixed', 'real', 'text', 'boolean'])

const isCount = (value: number, max: number) =>
  Number.isSafeInteger(value) && value >= 1 && value <= max
const isBind = (value: unknown) =>
  value === null ||
  typeof value === 'string' ||
  typeof value === 'boolean' ||
  (typeof value === 'number' &&
    Number.isFinite(value) &&
    (!Number.isInteger(value) || Number.isSafeInteger(value)))
const isCell = (value: unknown): value is Cell =>
  value === null || typeof value === 'string' || typeof value === 'boolean'

/** Account names may contain `_` where the matching host has `-`. */
const accountKey = (name: unknown) => String(name).toLowerCase().replaceAll('_', '-')

function readKey(pem: string) {
  try {
    const key = createPrivateKey(pem)
    if (key.asymmetricKeyType !== 'rsa') return undefined
    return key.export({ type: 'pkcs8', format: 'pem' }).toString()
  } catch {
    return undefined
  }
}

function connectionOptions(options: WarehouseOptions) {
  const { host, account, user, role, compute, queryTag, deadlineMs } = options
  const privateKey = readKey(options.privateKey)
  if (
    privateKey === undefined ||
    !HOST.test(host) ||
    !ACCOUNT.test(account) ||
    accountKey(host.split('.')[0]) !== accountKey(account) ||
    !USER.test(user) ||
    !NAME.test(role) ||
    !NAME.test(compute) ||
    !UUID.test(queryTag) ||
    !isCount(deadlineMs, MAX_DEADLINE_MS)
  )
    throw new WarehouseError('invalid_request')
  return {
    host,
    account,
    username: user,
    authenticator: 'SNOWFLAKE_JWT',
    privateKey,
    role,
    warehouse: compute,
    queryTag,
    application: 'Dipper',
    timeout: deadlineMs,
    sfRetryMaxLoginRetries: 1,
    resultPrefetch: 1,
    clientSessionKeepAlive: false,
    // Otherwise the driver turns NULL numbers into the text "NULL".
    representNullAsStringNull: false,
    // Empty, or the driver looks for logging settings in the environment and the home folder.
    clientConfigFile: '',
  }
}

/** Starts a call that reports through a callback. False if it fails or takes too long. */
async function confirms(start: (callback: (error: unknown) => void) => void) {
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const timer = setTimeout(() => resolve(false), CONFIRM_MS)
  try {
    start((error) => resolve(!error))
    return await promise
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** A session that can only read, as far as its SQL prefix shows. The role must enforce the rest. */
export async function openSession(
  options: WarehouseOptions,
  load: () => Promise<Driver>,
): Promise<WarehouseSession> {
  const { run, close } = await openRunner(options, load)
  return {
    async query(query) {
      if (!SELECT.test(query.sql)) throw new WarehouseError('invalid_request')
      return run(query)
    },
    close,
  }
}

/** Signs in and verifies the session, which starts in `database` when one is given. */
export async function openRunner(
  options: WarehouseOptions,
  load: () => Promise<Driver>,
  database?: string,
): Promise<Runner> {
  if (database !== undefined && !NAME.test(database)) throw new WarehouseError('invalid_request')
  const settings = { ...connectionOptions(options), ...(database !== undefined && { database }) }
  const { signal } = options
  if (signal?.aborted) throw new WarehouseError('cancelled')

  const endsAt = performance.now() + options.deadlineMs
  const ended = Promise.withResolvers<never>()
  ended.promise.catch(() => undefined) // Nothing may be waiting when the session ends.
  let ending: Promise<boolean> | undefined
  let connection: Connection | undefined
  let statement: Statement | undefined
  let rows: ReturnType<Statement['streamRows']> | undefined
  let busy = false

  const end = (code: WarehouseErrorCode) => {
    ending ??= (async () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      ended.reject(new WarehouseError(code))
      const [open, running] = [connection, statement]
      rows?.destroy()
      const cancelled = !running || (await confirms((done) => running.cancel(done)))
      const signedOut = !open || (await confirms((done) => open.destroy(done)))
      return cancelled && signedOut
    })()
    return ending
  }
  const cancel = () => void end('cancelled')
  const timer = setTimeout(() => void end('deadline'), options.deadlineMs)
  signal?.addEventListener('abort', cancel, { once: true })

  const run = async (
    open: Connection,
    sql: string,
    binds: readonly Bind[],
    maxRows: number,
  ): Promise<QueryResult> => {
    const seconds = Math.max(1, Math.ceil((endsAt - performance.now()) / 1000))
    const completed = Promise.withResolvers<Statement>()
    try {
      statement = open.execute({
        sqlText: sql,
        binds: [...binds],
        // Snowflake enforces these even if this process stops.
        parameters: {
          STATEMENT_TIMEOUT_IN_SECONDS: seconds,
          STATEMENT_QUEUED_TIMEOUT_IN_SECONDS: seconds,
          ROWS_PER_RESULTSET: maxRows + 1,
          MULTI_STATEMENT_COUNT: 1,
        },
        streamResult: true,
        rowMode: 'array',
        fetchAsString: ['Number'],
        complete: (error, done) =>
          error ? completed.reject(driverFailure('query_failed', error)) : completed.resolve(done),
      })
      const done = await completed.promise
      statement = undefined // It has finished, so there is nothing left to cancel.

      const columns = done.getColumns()
      if (!columns) throw new WarehouseError('query_failed')
      if (columns.some((column) => !CELL_TYPES.has(column.getType())))
        throw new WarehouseError('unsupported_result')
      const expected = done.getNumRows()
      if (expected > maxRows) throw new WarehouseError('result_too_large')

      const result: QueryResult = { columns: columns.map((column) => column.getName()), rows: [] }
      let characters = 0
      rows = done.streamRows()
      for await (const row of rows) {
        if (!Array.isArray(row) || row.length !== columns.length || !row.every(isCell))
          throw new WarehouseError('query_failed')
        for (const cell of row) characters += typeof cell === 'string' ? cell.length : 1
        if (characters > MAX_CHARACTERS || result.rows.length >= maxRows)
          throw new WarehouseError('result_too_large')
        result.rows.push(row)
      }
      if (result.rows.length !== expected) throw new WarehouseError('query_failed')
      return result
    } catch (error) {
      throw error instanceof WarehouseError ? error : driverFailure('query_failed', error)
    } finally {
      // A session that is ending has already taken what it must cancel.
      statement = undefined
      rows = undefined
    }
  }

  const start = async () => {
    let driver: Driver
    try {
      driver = await load()
    } catch {
      throw new WarehouseError('driver_failed')
    }
    if (ending) throw new WarehouseError('closed')
    const signedIn = Promise.withResolvers<void>()
    try {
      const open = driver.createConnection(settings)
      connection = open
      open.connect((error) => (error ? signedIn.reject(error) : signedIn.resolve()))
      await signedIn.promise
      return open
    } catch (error) {
      throw driverFailure('sign_in_refused', error)
    }
  }

  const verify = async (open: Connection) => {
    // By default a user's other roles stay active too, and would add to what this role can do.
    await run(open, 'USE SECONDARY ROLES NONE', [], 1)
    const { rows: identity } = await run(
      open,
      `SELECT CURRENT_ACCOUNT(), CURRENT_ORGANIZATION_NAME() || '-' || CURRENT_ACCOUNT_NAME(),
              CURRENT_ROLE(), CURRENT_WAREHOUSE(), CURRENT_SECONDARY_ROLES(), CURRENT_USER(),
              CURRENT_DATABASE()`,
      [],
      1,
    )
    const [locator, name, role, compute, secondary, user, current] = identity[0] ?? []
    if (
      ![accountKey(locator), accountKey(name)].includes(accountKey(options.account)) ||
      user !== options.user.toUpperCase() ||
      role !== options.role.toUpperCase() ||
      compute !== options.compute.toUpperCase() ||
      !hasNoRoles(secondary) ||
      (database !== undefined && current !== database.toUpperCase())
    )
      throw new WarehouseError('wrong_session')
  }

  let open: Connection
  try {
    open = await Promise.race([start(), ended.promise])
    await Promise.race([verify(open), ended.promise])
  } catch (error) {
    await end('closed')
    throw error
  }

  return {
    async run({ sql, binds = [], maxRows }) {
      if (ending) return ended.promise
      if (busy || !binds.every(isBind) || !isCount(maxRows, MAX_ROWS))
        throw new WarehouseError('invalid_request')
      busy = true
      try {
        return await Promise.race([run(open, sql, binds, maxRows), ended.promise])
      } finally {
        busy = false
      }
    },
    close: () => end('closed'),
  }
}

/** Snowflake describes the active secondary roles as `{"roles":"A,B","value":"ALL"}`. */
function hasNoRoles(description: Cell | undefined) {
  if (typeof description !== 'string') return false
  try {
    const value: unknown = JSON.parse(description)
    return (
      typeof value === 'object' &&
      value !== null &&
      'roles' in value &&
      value.roles === '' &&
      'value' in value &&
      value.value === ''
    )
  } catch {
    return false
  }
}
