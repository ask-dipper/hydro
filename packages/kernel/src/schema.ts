import { Type, type Static, type TProperties, type TSchema } from '@sinclair/typebox'
import { Ajv } from 'ajv'

export { Type, type Static, type TSchema }
export const object = <P extends TProperties>(properties: P) =>
  Type.Object(properties, { additionalProperties: false })

export const name = Type.String({ pattern: '^[a-z][a-z0-9_]{0,62}$' })
export const uuid = Type.String({ pattern: '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' })

const ajv = new Ajv({ strict: true, ownProperties: true })

// Only platform-owned schemas are compiled here, never raw workspace or caller input.
export function matches<T extends TSchema>(schema: T, value: unknown): value is Static<T> {
  return ajv.compile<Static<T>>(schema)(value)
}

export function checked<T extends TSchema>(schema: T, value: unknown): Static<T> {
  if (!matches(schema, value)) throw new Error('Invalid stored data')
  return value
}
