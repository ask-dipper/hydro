import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import type { Driver, Statement } from '../src/driver.ts'
import { openSession, WarehouseError, type WarehouseOptions } from '../src/session.ts'

export const key = (type: 'rsa' | 'ec') =>
  (type === 'rsa'
    ? generateKeyPairSync('rsa', { modulusLength: 2048 })
    : generateKeyPairSync('ec', { namedCurve: 'P-256' })
  ).privateKey
    .export({ type: 'pkcs8', format: 'pem' })
    .toString()
const privateKey = key('rsa')

export const options: WarehouseOptions = {
  host: 'myorg-my-prod.snowflakecomputing.com',
  account: 'MYORG-MY_PROD',
  user: 'DIPPER',
  privateKey,
  role: 'reader',
  compute: 'APPS',
  queryTag: '7b0f4a0e-3c57-4f0e-9a53-0a4f1f6f2f11',
  deadlineMs: 60_000,
}
export const secret = 'secret-row-or-account'
export const failure = (code: unknown) => Object.assign(new Error(secret), { code, data: secret })

type Execute = Parameters<ReturnType<Driver['createConnection']>['execute']>[0]
export interface Answer {
  columns?: [name: string, type: string][]
  rows?: unknown[]
  returned?: number
  error?: unknown
  /** Never completes. */
  hang?: boolean
  /** Completes, then never sends a row. */
  stall?: boolean
}
export const IDENTITY: (string | null)[] = [
  'XY12345',
  'MYORG-MY_PROD',
  'READER',
  'APPS',
  '{"roles":"","value":""}',
  'DIPPER',
  null,
]

/** Stands in for snowflake-sdk and records what reaches it. */
export function fake({
  identity = IDENTITY,
  answer = {},
  connect = (callback: (error?: unknown) => void) => callback(),
  confirm = true,
}: {
  identity?: unknown[]
  answer?: Answer | ((sql: string) => Answer)
  connect?: (callback: (error?: unknown) => void) => void
  confirm?: boolean
} = {}) {
  const calls: string[] = []
  const executed: Execute[] = []
  let settings: object = {}
  const driver: Driver = {
    createConnection: (given) => {
      settings = given
      return {
        connect: (callback) => connect(callback),
        destroy: (callback) => {
          calls.push('destroy')
          if (confirm) callback(undefined)
        },
        execute: (request) => {
          executed.push(request)
          const text: Answer['columns'] = Array.from({ length: 7 }, () => ['C', 'text'])
          const reply: Answer = request.sqlText.startsWith('USE')
            ? { columns: [['status', 'text']], rows: [['done']] }
            : request.sqlText.includes('CURRENT_ACCOUNT')
              ? { columns: text, rows: [identity] }
              : typeof answer === 'function'
                ? answer(request.sqlText)
                : answer
          const rows = reply.rows ?? []
          const statement: Statement = {
            getColumns: () =>
              reply.columns?.map(([name, type]) => ({ getName: () => name, getType: () => type })),
            getNumRows: () => reply.returned ?? rows.length,
            streamRows: () => {
              const stream = async function* () {
                if (reply.stall) await new Promise(() => undefined)
                yield* rows
              }
              return Object.assign(stream(), { destroy: () => calls.push('stream') })
            },
            cancel: (callback) => {
              calls.push('cancel')
              if (confirm) callback(undefined)
            },
          }
          if (!reply.hang) setImmediate(() => request.complete(reply.error, statement))
          return statement
        },
      }
    },
  }
  const load = () => Promise.resolve(driver)
  return {
    calls,
    executed,
    settings: () => settings,
    load,
    open: (changes: Partial<WarehouseOptions> = {}) =>
      openSession({ ...options, ...changes }, load),
  }
}

/** Expects one error code, and nothing the driver said anywhere in the error. */
export const fails = async (promise: Promise<unknown>, code: string, snowflakeCode?: string) => {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof WarehouseError)
    assert.equal(error.code, code)
    assert.equal(error.snowflakeCode, snowflakeCode)
    assert.equal(error.cause, undefined)
    assert.ok(!`${error.stack} ${JSON.stringify(error)}`.includes(secret))
    return true
  })
}
