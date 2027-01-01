import { rows, type Tx } from './db.ts'
import { Refusal, requireAccess } from './error.ts'
import { name, object, Type, type Static } from './schema.ts'
import type { Workspace } from './workspace.ts'

const operationName = Type.String({ pattern: '^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)?$' })
export const toolScope = object({
  operations: Type.Array(operationName, { uniqueItems: true, maxItems: 64 }),
  functions: Type.Array(name, { uniqueItems: true, maxItems: 64 }),
})
export type ToolScope = Static<typeof toolScope>
export const agentDefinition = object({
  kind: Type.Literal('agent'),
  name,
  instructions: Type.String({ minLength: 1, maxLength: 16000 }),
  model: name,
  tools: toolScope,
})

// Constructed only by the conversation worker or by the authenticated outside
// adapter. Neither an operation body nor a caller-supplied header selects this.
export interface Delegation {
  person: string
  agent: string
  grant: string | null
}
export interface Delegate extends Delegation {
  tools: ToolScope
}

export function configuredAgent(workspace: Workspace, person: string, agent: string) {
  const target = 'agent/' + agent
  const spec = workspace.get(target, agentDefinition)
  requireAccess(spec !== undefined && workspace.allows(person, 'agent.use', target))
  if (workspace.policies('agent.use', target).length) throw new Refusal('blocked')
  return spec
}

export async function delegate(
  tx: Tx,
  workspace: Workspace,
  identity: Delegation,
): Promise<Delegate> {
  const { person, agent, grant } = identity
  const active = await tx.query('select 1 from person where name=$1 and active for share', [person])
  requireAccess(active.rowCount === 1)
  const { tools } = configuredAgent(workspace, person, agent)
  if (grant === null) return { ...identity, tools }
  const [scope] = await rows(
    tx,
    toolScope,
    `
    select operations,functions from agent_grant
    where id=$1 and person=$2 and agent=$3 and revoked_at is null and expires_at>clock_timestamp()
    for share`,
    [grant, person, agent],
  )
  requireAccess(scope !== undefined)
  return {
    ...identity,
    tools: {
      operations: tools.operations.filter((op) => scope.operations.includes(op)),
      functions: tools.functions.filter((fn) => scope.functions.includes(fn)),
    },
  }
}

export function mayCall(agent: Delegate, op: string, fn?: string) {
  return (
    agent.tools.operations.includes(op) && (fn === undefined || agent.tools.functions.includes(fn))
  )
}

export function attribution(person: string, agent?: string | null, grant?: string | null) {
  const represented = 'person/' + person
  return agent
    ? { actor: 'agent/' + agent, represented, grant: grant ?? null }
    : { actor: represented }
}
