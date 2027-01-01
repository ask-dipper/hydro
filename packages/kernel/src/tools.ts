import { availableToAgent, type Operation } from './operation.ts'
import type { Delegate } from './delegation.ts'

export interface Tool {
  name: string
  description: string
  inputSchema: { type: 'object'; [key: string]: unknown }
}

/** The built-in agent must not receive a partial tool result as if it were complete. */
export const toolResultBytes = 16_384

export const toolName = (operation: string) => operation.replaceAll('.', '_')
type Exposed = Tool & { operation: Operation }
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((k) => typeof k === 'string')
}
const keyField = {
  type: 'string',
  pattern: '^[A-Za-z0-9_-]{1,128}$',
  description:
    'Reuse this key when retrying within this grant. After reauthorization, check the earlier result before starting new work.',
}

// Expose the very same schemas to both clients. The conversation worker
// supplies an immutable key itself. Outside clients have to retain theirs.
export function agentTools(operations: readonly Operation[], agent: Delegate) {
  const tools: Exposed[] = []
  for (const op of operations) {
    if (!availableToAgent(op, agent)) continue
    const { type, properties } = op.input
    const required: unknown = op.input['required']
    if (
      type !== 'object' ||
      !isObject(properties) ||
      Object.hasOwn(properties, 'request_key') ||
      (required !== undefined && !strings(required))
    )
      throw new Error('Expected an object operation schema')
    const name = toolName(op.name)
    if (tools.some((tool) => tool.name === name)) throw new Error('Ambiguous tool name')
    const needsKey = agent.grant !== null && op.effect !== 'read'
    tools.push({
      operation: op,
      name,
      description:
        (op.description ?? op.name) +
        ' Effect: ' +
        op.effect +
        '.' +
        (agent.grant && op.name === 'operation.describe'
          ? ' Describes the underlying operation. Use underscores instead of dots in tool names and add request_key to all non-read inputs.'
          : ''),
      inputSchema: {
        ...op.input,
        type: 'object',
        ...(needsKey && {
          properties: { ...properties, request_key: keyField },
          required: [...(required ?? []), 'request_key'],
        }),
      },
    })
  }
  return tools
}
