import assert from 'node:assert/strict'
import { checked, object, Type, uuid } from '../../packages/kernel/src/index.ts'
import type { Snapshot } from '../../packages/data/test/record-copy.ts'
import { publish, sign } from './changes.ts'
import { field, id } from './flow.ts'
import { refused, result, success } from './headless.ts'
import { type planning, recordTools } from './plans.ts'

export const projection = { dataset: 'plans', measure: 'discount', where: { status: 'ready' } }
export const connection = 'reporting'
export const tools = [...recordTools, 'record.search', 'record.snapshot', 'record.total']
const integer = Type.Integer()
const recordSchema = object({
  record: uuid,
  version: integer,
  amount: integer,
  matched: Type.Boolean(),
  revision: Type.String(),
})

type App = Awaited<ReturnType<typeof planning>>
// Add a connection to the existing planning workspace. The original mark
// belongs to the earlier revision; records are not re-saved on activation.
export async function reporting(f: App) {
  await f.login('admin')
  const reader = {
    kind: 'group',
    name: 'readers_of_copies',
    members: ['person/maya'],
    allows: [
      { may: ['record.snapshot', 'record.total'], on: ['dataset/plans'] },
      { may: ['connection.test'], on: ['connection/reporting'] },
    ],
  }
  const binding = { kind: 'connection', connector: 'snowflake', name: connection, account: 'dev' }
  const helper = {
    ...f.files.helper,
    tools: {
      ...f.files.helper.tools,
      operations: [...new Set([...f.files.helper.tools.operations, ...tools])],
    },
  }
  const revision = await publish(f, { put: [reader, binding, helper] })
  const write = { dataset: 'plans', revision }
  const copy = async (): Promise<Snapshot> => {
    const reply = success(await f.call('maya', 'record.snapshot', projection))
    const source = field(reply, 'result')
    const snapshot = id(reply, 'trace')
    assert.partialDeepStrictEqual(source, { ...projection, revision, snapshot })
    const records = checked(Type.Array(recordSchema), field(source, 'records'))
    return {
      run: snapshot,
      generation: checked(integer, field(source, 'generation')),
      observedAt: id(source, 'observed_at'),
      records: records.map(({ record, amount, revision, version, matched }) => ({
        id: record,
        version,
        amount,
        revision,
        state: matched ? 'ready' : 'draft',
      })),
    }
  }
  const request = (record?: string) => ({ ...projection, connection, ...(record && { record }) })
  const total = (record?: string) => f.get('maya', 'record.total', request(record))
  const update = (record: string, base: number, discount: number) =>
    f.get('sam', 'record.update', { ...f.edit(record, base, { discount }), revision })
  const mark = async (record: string, base: number) => {
    const answer = await sign(f, 'maya', 'record.decide', {
      ...write,
      record,
      base,
      fields: { status: 'ready' },
    })
    assert.partialDeepStrictEqual(result(answer), { record, version: base + 1 })
  }
  const denied = async () => {
    refused(await f.call('sam', 'record.snapshot', projection), 'forbidden')
    refused(await f.call('sam', 'record.total', request()), 'forbidden')
  }
  const connect = async (host: object, preload?: string) => {
    await f.app.stop(true)
    await f.app.start(f.accounts, preload, { DIPPER_WAREHOUSES: JSON.stringify({ dev: host }) })
  }
  return {
    write,
    reader,
    helper,
    binding,
    copy,
    request,
    total,
    update,
    mark,
    denied,
    connect,
  }
}
