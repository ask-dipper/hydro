// Preloaded only in a test server. Its warehouse subprocess gets this file in place of the Snowflake
// SDK, so no driver that could reach a network ever loads. `mode` in the folder named by this file's
// own address says how to answer, and `calls` there collects what reached the driver.
import child from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { registerHooks, syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import type { Driver, Statement } from '../../packages/data/src/driver.ts'

export type SnowflakeMode =
  | 'rows'
  | 'empty'
  | 'refuse'
  | 'wrong_role'
  | 'exit'
  | 'duplicate'
  | 'unconfirmed'
  | 'early'
  | 'hold_copy'

const folder = new URL(import.meta.url).searchParams.get('at') ?? ''
const record = (call: unknown) =>
  appendFileSync(join(folder, 'calls'), JSON.stringify([process.pid, call]) + '\n')

const { spawn } = child
Object.assign(child, {
  spawn: (command: string, args: string[], options: child.SpawnOptions) =>
    args[0]?.endsWith('/packages/server/src/warehouse.ts')
      ? spawn(command, ['--import', import.meta.url, ...args], options)
      : spawn(command, args, options),
})
syncBuiltinESMExports()

registerHooks({
  resolve: (specifier, context, next) =>
    specifier === 'snowflake-sdk' || specifier.startsWith('snowflake-sdk/')
      ? { url: import.meta.url, shortCircuit: true }
      : next(specifier, context),
})

const driver: Driver = {
  createConnection: ({ role, warehouse, username, account }) => ({
    connect: (callback) => callback(undefined),
    destroy: (callback) => {
      record('destroy')
      callback(
        readFileSync(join(folder, 'mode'), 'utf8') === 'unconfirmed'
          ? new Error('driver secret')
          : undefined,
      )
    },
    execute: ({ sqlText, complete }) => {
      record(sqlText)
      const mode = readFileSync(join(folder, 'mode'), 'utf8')
      const summary = sqlText.startsWith('WITH matching_columns')
      const copy =
        sqlText.startsWith('SELECT m.copy_id, m.run_id,') ||
        sqlText.startsWith('WITH DIPPER_CHECKED_RECORDS AS')
      const read = sqlText.startsWith('SELECT COUNT(*)') || summary || copy
      // Even a well-formed reply on the private channel isn't enough
      // when the process has not reported a successful completion.
      if (summary && mode === 'early') {
        process.send?.(
          {
            previous: '100.0000000000',
            yesterday: '9.0000000000',
            statement: '88888888-8888-8888-8888-888888888888',
            observed_at: new Date().toISOString(),
          },
          () => process.exit(1),
        )
      }
      // An exit that looks like success, but not the one a preflight makes.
      if (read && mode === 'exit') process.exit(0)
      // Whatever a driver prints must not reach the server's logs.
      console.log(sqlText)
      console.error(sqlText)
      const row = summary
        ? [
            '8',
            '1',
            '0',
            mode === 'duplicate' ? '1' : '0',
            '0',
            mode === 'empty' ? null : '100.0000000000',
            '79.9999999999',
            new Date().toISOString(),
          ]
        : sqlText === 'SELECT LAST_QUERY_ID()'
          ? ['88888888-8888-8888-8888-888888888888']
          : read
            ? [mode === 'rows' ? '1' : '0']
            : sqlText.startsWith('USE')
              ? ['done']
              : [
                  'LOCATOR',
                  account,
                  mode === 'wrong_role' ? 'OTHER' : role,
                  warehouse,
                  '{"roles":"","value":""}',
                  username,
                  null,
                ]
      // The test writes only synthetic results, never a statement or a credential.
      const values: unknown = copy ? JSON.parse(readFileSync(join(folder, 'copy'), 'utf8')) : [row]
      if (!Array.isArray(values) || !values.every(Array.isArray))
        throw new Error('Expected fixture rows')
      const data: unknown[][] = values
      const statement: Statement = {
        getColumns: () =>
          (data[0] ?? []).map(() => ({ getName: () => 'C', getType: () => 'text' })),
        getNumRows: () => data.length,
        streamRows: () => {
          const stream = async function* () {
            for (const value of data) yield await Promise.resolve(value)
          }
          return Object.assign(stream(), { destroy: () => undefined })
        },
        cancel: (callback) => callback(undefined),
      }
      const error = Object.assign(new Error(sqlText), { code: '002003' })
      const answer = () => {
        if (copy && readFileSync(join(folder, 'mode'), 'utf8') === 'hold_copy')
          setTimeout(answer, 25)
        else complete(read && mode === 'refuse' ? error : undefined, statement)
      }
      if (!summary || mode !== 'early') setImmediate(answer)
      return statement
    },
  }),
}
// Also answers for the SDK's own HTTP client, which the platform configures but never calls here.
export default {
  ...driver,
  configure: () => undefined,
  default: { interceptors: { request: { use: () => undefined } } },
}
