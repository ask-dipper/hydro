import {
  object,
  operation,
  Refusal,
  requireAccess,
  rows,
  Type,
  uuid,
  mayCall,
  delegate,
  type Call,
} from '@dipper/kernel'

// A plan is a request for a person to open a fixed comparison in a private
// terminal. It neither chooses the connection nor runs a query. The only
// durable reference is to the ordinary audit event for the tool call.
const target = 'workspace/current'
function allowed({ workspace, person }: Call) {
  requireAccess(workspace.allows(person, 'warehouse.plan', target))
  if (workspace.policies('warehouse.plan', target).length) throw new Refusal('blocked')
}
export const planReport = operation({
  name: 'warehouse.plan',
  effect: 'read',
  delegation: 'operation',
  description:
    'Offer a private comparison of non-test, non-cancelled order subtotals for yesterday vs the same weekday a week earlier. No network call or data here. Only the person can choose a warehouse and read it. You cannot see the result. Never request its contents.',
  input: object({
    measure: Type.Literal('order_subtotal'),
    day: Type.Literal('yesterday'),
    compare: Type.Literal('prior_week'),
  }),
  output: object({ request: uuid, private: Type.Literal(true), notice: Type.String() }),
  authorize(call) {
    allowed(call)
    return { target }
  },
  execute: ({ trace }) => ({
    request: trace,
    private: true as const,
    notice:
      'Prepared a private comparison. The terminal can open it separately if authorized. No warehouse data was read here. Do not claim a result, assume freshness or ask for the amounts.',
  }),
})

const link = object({
  actor: Type.String(),
  grant: Type.Union([uuid, Type.Null()]),
  revision: Type.String(),
})
// The trace only connects the two audit trails, never authorizes a read.
// Recheck both sides and expire the pointer on edits or revocation.
export async function verifyPlan(call: Call, request: string) {
  allowed(call)
  const { tx, workspace, person } = call
  const [entry] = await rows(
    tx,
    link,
    `select actor,grant_id as "grant",revision from audit_event
   where trace=$1 and operation='warehouse.plan' and outcome='ok' and target=$2
    and coalesce(represented,actor)=$3`,
    [request, target, 'person/' + person],
  )
  requireAccess(entry !== undefined)
  if (entry.revision !== workspace.revision) throw new Refusal('stale')
  if (entry.actor.startsWith('agent/')) {
    const agent = entry.actor.slice('agent/'.length)
    requireAccess(
      mayCall(
        await delegate(tx, workspace, { person, agent, grant: entry.grant }),
        'warehouse.plan',
      ),
    )
  }
}
