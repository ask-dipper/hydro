import { text } from 'node:stream/consumers'
import { checked, name, object, Type, uuid } from '@dipper/kernel'
import { recordCopy } from '@dipper/work'

const identifier = Type.String({ minLength: 1, maxLength: 255 })
const part = Type.String({ pattern: '^[A-Z_][A-Z0-9_]{0,127}$' })
const source = object({ database: part, schema: part, table: part })
const records = object({
  database: part,
  schema: Type.String({ pattern: '^DIPPER_TEST_[A-F0-9]{32}$' }),
})
const currency = Type.String({ pattern: '^[A-Z]{3}$' })
const credentials = {
  host: identifier,
  account: identifier,
  user: identifier,
  privateKey: Type.String({ minLength: 1, maxLength: 16384 }),
  role: identifier,
  compute: identifier,
}
// Host configuration alone determines what can be read.
export const warehouse = object({
  ...credentials,
  probe: Type.Optional(source),
  records: Type.Optional(
    object({
      dataset: name,
      ...records.properties,
    }),
  ),
  comparison: Type.Optional(object({ source, timezone: identifier, currency })),
})
const day = object({ start: identifier, end: identifier })
export const request = object({
  ...credentials,
  queryTag: uuid,
  probe: Type.Optional(source),
  records: Type.Optional(records),
  comparison: Type.Optional(object({ source, currency, previous: day, yesterday: day })),
})
// The only data the parent will accept on the private IPC channel.
const amount = Type.Union([
  Type.String({ pattern: '^-?(0|[1-9][0-9]{0,29})\\.[0-9]{10}$' }),
  Type.Null(),
])
export const totals = object({
  previous: amount,
  yesterday: amount,
  statement: uuid,
  observed_at: Type.String({
    pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$',
  }),
})

// Require the expected result code after sign-out, not just an IPC message.
// Node uses none of these nonzero codes itself.
export const exits = { identity: 0, empty: 40, rows: 41, summary: 42, records: 43 }

if (import.meta.main) {
  process.exitCode = 1
  try {
    const { probe, comparison, records, ...identity } = checked(
      request,
      JSON.parse(await text(process.stdin)),
    )
    const { openWarehouse, preflightWarehouse, warehouseSummary, warehouseRecordTotal } =
      await import('@dipper/data')
    const options = { ...identity, deadlineMs: 8500 }
    if (records) {
      if (probe || comparison || !process.send) throw new Error('Expected a private record channel')
      const answer = await warehouseRecordTotal(options, records)
      process.send(checked(recordCopy, answer))
      process.exitCode = exits.records
    } else if (comparison) {
      if (probe || !process.send) throw new Error('Expected a private comparison channel')
      const { source, ...days } = comparison
      const answer = await warehouseSummary(options, source, days)
      process.send(checked(totals, answer))
      process.exitCode = exits.summary
    } else if (probe)
      process.exitCode = (await preflightWarehouse(options, probe)) ? exits.rows : exits.empty
    else {
      const session = await openWarehouse(options)
      if (await session.close()) process.exitCode = exits.identity
    }
  } catch {
    // Never return driver errors. Even their numbers can expose the account.
  }
}
