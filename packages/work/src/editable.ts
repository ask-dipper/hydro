import { isDay } from '@dipper/calendar'
import { Type, matches, name, object, type Static } from '@dipper/kernel'

const required = Type.Literal(true)
const safe = { minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }
const string = Type.Literal('string')
const values = Type.Array(name, { minItems: 2, maxItems: 32, uniqueItems: true })

// Every column always has a value: the platform generates it, the caller must
// supply it, or the definition gives a default. There are no nulls to interpret.
const column = Type.Union([
  object({ type: string, generated: Type.Literal(true) }),
  object({ type: string, required, maxLength: Type.Integer({ minimum: 1, maximum: 4096 }) }),
  object({
    type: Type.Literal('integer'),
    required,
    min: Type.Integer(safe),
    max: Type.Integer(safe),
  }),
  object({ type: Type.Literal('date'), required }),
  object({ type: string, required, values }),
  // Only a choice can stand for a decision, and only a default gives it a state to return to.
  object({ type: string, values, default: name, needs_person: Type.Optional(Type.Literal(true)) }),
])

// A non-default choice requiring human review. Never let an ordinary
// string or a default stand in for that decision.
export const mark = Type.Record(name, name, {
  minProperties: 1,
  maxProperties: 1,
  additionalProperties: false,
})

export const editable = object({
  kind: Type.Literal('dataset'),
  name,
  description: Type.String({ minLength: 1, maxLength: 1000, pattern: '\\S' }),
  editable: Type.Literal(true),
  grain: Type.Tuple([name]),
  columns: Type.Record(name, column, {
    additionalProperties: false,
    minProperties: 2,
    maxProperties: 32,
  }),
  // While two current records both hold this mark, these columns may not all be equal.
  unique_when: Type.Optional(
    object({
      columns: Type.Array(name, { minItems: 1, maxItems: 4, uniqueItems: true }),
      where: mark,
    }),
  ),
})
export type Editable = Static<typeof editable>
export type Column = Static<typeof column>
export type Fields = Record<string, string | number>

// A valid column name can still be one that every object inherits.
const inherited = (key: string) => key === 'prototype' || key in Object.prototype

export function markOf(dataset: Editable, where: Static<typeof mark>) {
  const [pair] = Object.entries(where)
  if (!pair || Object.keys(where).length !== 1) return
  const [key, value] = pair
  const c = Object.hasOwn(dataset.columns, key) && dataset.columns[key]
  if (c && 'needs_person' in c && c.needs_person && value !== c.default && c.values.includes(value))
    return pair
  return undefined
}

// Free text has many spellings of one value, and a default is not something anyone chose.
const comparable = (c: Column | undefined) => !!c && 'required' in c && !('maxLength' in c)

export function validateEditable(raw: unknown): Editable {
  if (!matches(editable, raw)) throw new Error('Invalid editable dataset')
  const columns = Object.entries(raw.columns)
  const generated = columns.filter(([, c]) => 'generated' in c).map(([key]) => key)
  if (generated.length !== 1 || generated[0] !== raw.grain[0])
    throw new Error('An editable dataset needs one generated column, named by its grain')
  for (const [key, c] of columns) {
    if (inherited(key)) throw new Error('Reserved column name')
    if ('min' in c && c.min > c.max) throw new Error('Invalid column bounds')
    if ('default' in c && !c.values.includes(c.default)) throw new Error('Invalid column default')
  }
  const rule = raw.unique_when
  if (
    rule &&
    (!markOf(raw, rule.where) ||
      !rule.columns.every((key) => Object.hasOwn(raw.columns, key) && comparable(raw.columns[key])))
  )
    throw new Error('Invalid unique_when')
  return raw
}

// Postgres cannot store NUL or half a surrogate pair, and other control characters
// can disguise a value in a terminal. Text keeps its tabs and line breaks.
const control = /(?![\t\n\r])\p{Cc}/u

/** Whether a caller may give this column this exact value. Never true for a generated column. */
export function accepts(c: Column, value: unknown): value is string | number {
  if ('generated' in c) return false
  if (c.type === 'date') return isDay(value)
  if ('values' in c) return typeof value === 'string' && c.values.includes(value)
  if ('min' in c)
    return (
      typeof value === 'number' &&
      Number.isSafeInteger(value) &&
      !Object.is(value, -0) &&
      value >= c.min &&
      value <= c.max
    )
  return (
    typeof value === 'string' &&
    value.length <= c.maxLength &&
    value.trim() !== '' &&
    value.isWellFormed() &&
    !control.test(value)
  )
}
