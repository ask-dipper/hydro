import { validateEditable } from '../src/editable.ts'
import { newRecord, type RecordState } from '../src/record-edit.ts'

export const id = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b'

export const notes = () => {
  const definition = {
    kind: 'dataset' as const,
    name: 'notes',
    description: 'One row for each note.',
    editable: true as const,
    grain: ['note_id'] as [string],
    columns: {
      note_id: { type: 'string' as const, generated: true as const },
      title: { type: 'string' as const, required: true as const, maxLength: 20 },
      score: { type: 'integer' as const, required: true as const, min: 0, max: 100 },
      area: { type: 'string' as const, required: true as const, values: ['east', 'west'] },
      state: {
        type: 'string' as const,
        values: ['open', 'ready', 'closed'],
        default: 'open',
        needs_person: true as const,
      },
      check: {
        type: 'string' as const,
        values: ['no', 'yes'],
        default: 'no',
        needs_person: true as const,
      },
    },
  }
  validateEditable(definition)
  return definition
}

/** The same notes with a calendar day. */
export const dated = () => {
  const definition = notes()
  return {
    ...definition,
    columns: { ...definition.columns, due: { type: 'date' as const, required: true as const } },
  }
}

export const note = (): RecordState =>
  newRecord(notes(), { id, by: 'person', fields: { title: 'One', score: 15, area: 'east' } })
