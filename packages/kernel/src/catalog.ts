import { requireAccess } from './error.ts'
import { availableToAgent, operation, type Call, type Operation } from './operation.ts'
import { object, Type } from './schema.ts'

const description = object({
  name: Type.String(),
  description: Type.String(),
  effect: Type.String(),
  needs_person: Type.Boolean(),
})
const summarize = ({ name, description, effect, human }: Operation) => ({
  name,
  description: description ?? name,
  effect,
  needs_person: human,
})

// Platform metadata only. Discovery does not check workspace inputs or
// guarantee a future call will succeed. No workspace object names go here.
export function catalog(operations: readonly Operation[]) {
  const all = [...operations]
  const available = ({ agent }: Call) =>
    agent ? all.filter((op) => availableToAgent(op, agent)) : all

  all.push(
    operation({
      name: 'operation.search',
      description: 'Find platform operations by name or description.',
      delegation: 'operation',
      effect: 'read',
      input: object({ query: Type.Optional(Type.String({ maxLength: 120 })) }),
      output: Type.Array(description),
      authorize: () => ({ target: 'workspace/current' }),
      execute(call, { query }) {
        const words = (query ?? '').toLowerCase().split(/\s+/)
        return available(call)
          .map(summarize)
          .filter((op) => {
            const text = (op.name + ' ' + op.description).toLowerCase()
            return words.every((word) => text.includes(word))
          })
      },
    }),
    operation({
      name: 'operation.describe',
      description:
        'Inspect the input, output, effect and human decision requirement for an operation.',
      delegation: 'operation',
      effect: 'read',
      input: object({ name: Type.String({ minLength: 1, maxLength: 128 }) }),
      output: object({ ...description.properties, input: Type.Unknown(), output: Type.Unknown() }),
      authorize(call, { name }) {
        const op = available(call).find((op) => op.name === name)
        requireAccess(op !== undefined)
        return { target: 'operation/' + op.name, op }
      },
      execute: (_call, _input, { op }) => ({
        ...summarize(op),
        input: op.input,
        output: op.output,
      }),
    }),
  )
  return all
}
