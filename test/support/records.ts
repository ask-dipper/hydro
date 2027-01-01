import { notes } from '../../packages/work/test/editable-fixture.ts'
import { delegatedWorkspace } from './agent.ts'
import { fixture, id, field } from './flow.ts'

export const recordOps = [
  'record.describe',
  'record.get',
  'record.history',
  'record.search',
  'record.update',
  'record.restore',
  'record.create',
]
export const fields = { title: 'Private draft', score: 10, area: 'east' }
export const dataset = 'notes'
export function notebook() {
  const w = delegatedWorkspace()
  const editors = {
    kind: 'group',
    name: 'editors',
    members: ['person/maya', 'person/sam'],
    allows: [{ may: [...recordOps, 'record.decide'], on: ['dataset/notes'] }],
  }
  const helper = { ...w.helper, tools: { operations: recordOps, functions: [] } }
  return { ...w, editors, helper, notes: notes() }
}

export async function book() {
  const files = notebook()
  const f = await fixture(true, files)
  const write = { dataset, revision: f.revision }
  const create = async (key?: string) =>
    id(await f.get('maya', 'record.create', { ...write, fields }, key), 'record')
  const current = async (record: string, actor: 'maya' | 'sam' | 'admin' = 'maya') =>
    field(await f.get(actor, 'record.get', { dataset, record }), 'current')
  const edit = (record: string, base: number, changes: Record<string, string | number>) => ({
    ...write,
    edits: [{ record, base, fields: changes }],
  })
  const decision = (record: string, base: number) => ({
    ...write,
    record,
    base,
    fields: { state: 'ready' },
  })
  return { ...f, files, create, current, edit, decision, write }
}
