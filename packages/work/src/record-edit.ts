import { Refusal, Type, matches, name, object, uuid, type Static } from '@dipper/kernel'
import { accepts, type Column, type Editable, type Fields } from './editable.ts'

export const version = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
const value = Type.Union([Type.String(), Type.Number()])
export const state = object({
  version,
  values: Type.Record(name, value, { additionalProperties: false }),
  // The version that last touched each column. Comparing values instead would miss
  // a column that someone changed and then changed back.
  changed: Type.Record(name, version, { additionalProperties: false }),
})
export const submitted = Type.Record(name, value, {
  additionalProperties: false,
  maxProperties: 32,
})

export type RecordState = Static<typeof state>
/** `person` only when the platform itself took the choice from the person. Everything else is `agent`. */
export type By = 'person' | 'agent'
export type Edit = { by: By; base: number; fields: Fields }
export type Edited = {
  /** The same version as before when the edit changes nothing. */
  record: RecordState
  /** Someone else's edit to other columns was kept too. */
  merged: boolean
  /** Marks this edit returned to their defaults. */
  reset: string[]
}

const isMark = (c: Column) => 'needs_person' in c && c.needs_person === true

// Returns a private copy, so a getter cannot answer differently after the check.
function accept(definition: Editable, raw: unknown, by: By): Fields {
  let fields: unknown
  try {
    fields = structuredClone(raw)
  } catch {
    throw new Refusal('invalid_input')
  }
  if (!matches(submitted, fields)) throw new Refusal('invalid_input')
  for (const [key, given] of Object.entries(fields)) {
    const c = Object.hasOwn(definition.columns, key) ? definition.columns[key] : undefined
    if (!c) throw new Refusal('invalid_input')
    // Naming a mark is a decision whatever the value, so an agent cannot clear one either.
    if (isMark(c) && by !== 'person') throw new Refusal('forbidden')
    if (!accepts(c, given)) throw new Refusal('invalid_input')
  }
  return fields
}

function stored(definition: Editable, current: RecordState) {
  const columns = Object.entries(definition.columns)
  const sound =
    matches(state, current) &&
    Object.keys(current.values).length === columns.length &&
    Object.keys(current.changed).length === columns.length &&
    columns.every(([key, c]) => {
      const held = current.values[key]
      const at = current.changed[key]
      return (
        at !== undefined &&
        at <= current.version &&
        ('generated' in c ? matches(uuid, held) : accepts(c, held))
      )
    })
  if (!sound) throw new Error('Invalid stored data')
}

export function newRecord(
  definition: Editable,
  input: { id: string; by: By; fields: Fields },
): RecordState {
  if (!matches(uuid, input.id)) throw new Error('Invalid record ID')
  const fields = accept(definition, input.fields, input.by)
  const values = Object.entries(definition.columns).map(([key, c]) => {
    const given = 'generated' in c ? input.id : (fields[key] ?? ('default' in c ? c.default : null))
    if (given === null) throw new Refusal('invalid_input')
    return [key, given] as const
  })
  return {
    version: 1,
    values: Object.fromEntries(values),
    changed: Object.fromEntries(values.map(([key]) => [key, 1])),
  }
}

// Restoration is a full replacement of ordinary fields, never a
// decision. Treat it as a fresh edit of the current record so a mark
// cannot return and the old per-column conflict clocks cannot go back.
export function restoreRecord(
  definition: Editable,
  current: RecordState,
  source: RecordState,
): Edited {
  stored(definition, source)
  const key = definition.grain[0]
  if (source.version >= current.version || source.values[key] !== current.values[key])
    throw new Refusal('invalid_input')
  const fields: Fields = {}
  for (const [key, c] of Object.entries(definition.columns)) {
    if ('generated' in c || isMark(c)) continue
    const value = source.values[key]
    if (value === undefined) throw new Error('Missing stored value')
    fields[key] = value
  }
  if (!Object.keys(fields).length) throw new Refusal('unchanged')
  const next = changeRecord(definition, current, { by: 'agent', base: current.version, fields })
  if (next.record.version === current.version) throw new Refusal('unchanged')
  return next
}

/**
 * Applies an edit to the current record, or refuses all of it.
 * Read `current` and save the result in one transaction that locks the record.
 */
export function changeRecord(definition: Editable, current: RecordState, edit: Edit): Edited {
  stored(definition, current)
  const fields = accept(definition, edit.fields, edit.by)
  const named = Object.keys(fields)
  if (!named.length || !matches(version, edit.base)) throw new Refusal('invalid_input')

  const marks = Object.entries(definition.columns).flatMap(([key, c]) =>
    isMark(c) && 'default' in c ? [{ key, rest: c.default }] : [],
  )
  const marked = marks.filter(({ key, rest }) => current.values[key] !== rest)
  const touchedSince = (key: string) => (current.changed[key] ?? Infinity) > edit.base
  if (edit.base > current.version) throw new Refusal('stale')
  // A decision covers the whole record its maker saw, so it never merges in either direction.
  if (
    edit.base < current.version &&
    (named.some(touchedSince) ||
      marked.length > 0 ||
      marks.some(({ key }) => Object.hasOwn(fields, key) || touchedSince(key)))
  )
    throw new Refusal('stale')

  if (named.every((key) => fields[key] === current.values[key]))
    return { record: current, merged: false, reset: [] }

  const reset = marked.filter(({ key }) => !Object.hasOwn(fields, key))
  const next: Fields = {
    ...current.values,
    ...fields,
    ...Object.fromEntries(reset.map(({ key, rest }) => [key, rest])),
  }
  const to = current.version + 1
  // A reconfirmed mark counts as touched although its value stays the same.
  const touched = (key: string) =>
    next[key] !== current.values[key] ||
    marks.some((mark) => mark.key === key && Object.hasOwn(fields, key))
  return {
    record: {
      version: to,
      values: next,
      changed: Object.fromEntries(
        Object.entries(current.changed).map(([key, at]) => [key, touched(key) ? to : at]),
      ),
    },
    merged: edit.base < current.version,
    reset: reset.map(({ key }) => key),
  }
}
