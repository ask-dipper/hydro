import { type Operation, type RequestOptions } from '@dipper/kernel'

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
export function externalInput(op: Operation, args: unknown, limit?: string) {
  const options: RequestOptions = limit !== undefined ? { limit } : {}
  if (op.effect === 'read' || !isObject(args)) return { input: args, options }
  const { request_key, ...input } = args
  // Missing or malformed keys go through the registry, which records the refusal.
  options.key = typeof request_key === 'string' ? request_key : ''
  return { input, options }
}
