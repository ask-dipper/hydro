import {
  Type,
  guidance,
  name,
  object,
  operation,
  requireAccess,
  type Call,
  type Static,
} from '@hydro/kernel'
import { inputStep, invocation, plan, values } from './definition.ts'
import { resolveStart, startInput } from './record-source.ts'
import { rowPin } from './record-contract.ts'
import { guidanceFor } from './guidance.ts'

export const previewed = object({
  context: Type.Optional(guidance),
  target: Type.String(),
  action: Type.String(),
  connection: Type.String(),
  account: name,
  effect: Type.Literal('external'),
  undo: Type.String(),
  delivery: Type.Literal('unknown'),
  approvals: Type.Array(Type.String()),
  network: Type.Optional(Type.Array(Type.String())),
  input: values,
  prompt: Type.Optional(inputStep),
  row: Type.Optional(rowPin),
  revision: Type.String(),
})

export function describePlan(
  call: Call,
  input: Static<typeof invocation>,
  {
    target,
    action,
    connection,
    account,
    approvals,
    undo,
    prompt,
    code,
  }: Omit<ReturnType<typeof plan>, 'declaration' | 'connector'>,
): Static<typeof previewed> {
  return {
    ...guidanceFor(call, { function: input.function, connection }),
    target,
    action,
    connection,
    account,
    approvals,
    ...(code?.network?.length && { network: code.network }),
    input: input.input,
    ...(prompt && { prompt }),
    effect: 'external',
    undo: code?.network?.length ? 'none' : undo,
    delivery: 'unknown',
    revision: call.workspace.revision,
  }
}

export const preview = operation({
  name: 'run.preview',
  description:
    'Preview an external action, destination and approvals. Sends nothing. For a pipeline use dataset.preview.',
  delegation: 'function',
  effect: 'read',
  input: startInput,
  output: previewed,
  async authorize(call, input) {
    const { workspace, person, agent } = call
    if (agent) requireAccess(agent.tools.functions.includes(input.function))
    const { request, row } = await resolveStart(call, input, false)
    return {
      ...plan(workspace, person, request, undefined, row?.dataset, agent ? 'agent' : 'person'),
      request,
      row,
    }
  },
  execute: (call, _, resolved) => ({
    ...describePlan(call, resolved.request, resolved),
    ...(resolved.row && { row: resolved.row }),
  }),
})
