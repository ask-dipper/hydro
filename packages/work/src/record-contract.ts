import { name, object, Type, uuid, type Static, type Workspace } from '@dipper/kernel'
import { mark, markOf } from './editable.ts'
import { datasetDefinition } from './pipeline.ts'
import { version } from './record-edit.ts'

export { markOf }
export const actsOn = object({ dataset: name, where: mark })
export const rowRef = object({ dataset: name, record: uuid, version })
export const rowPin = object({ ...rowRef.properties, marked_by: Type.String(), trace: uuid })
export type RowPin = Static<typeof rowPin>

export function checkBinding(
  workspace: Workspace,
  binding: Static<typeof actsOn>,
  fields: Record<string, { type: string }>,
  overlap: string[],
  supplied: string[],
) {
  const dataset = workspace.get('dataset/' + binding.dataset, datasetDefinition)
  if (
    !dataset ||
    !('editable' in dataset) ||
    overlap.length !== 1 ||
    overlap[0] !== dataset.grain[0]
  )
    throw new Error('A record action must overlap on its generated key')
  if (supplied.some((key) => Object.hasOwn(dataset.columns, key)))
    throw new Error('A prompt cannot replace a record column')
  if (!markOf(dataset, binding.where)) throw new Error('Expected a non-default protected mark')
  for (const [key, field] of Object.entries(fields)) {
    if (!Object.hasOwn(dataset.columns, key) || dataset.columns[key]?.type !== field.type)
      throw new Error('Action inputs must name compatible record columns')
  }
}
