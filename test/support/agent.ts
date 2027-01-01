import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { registry, type Delegation } from '../../packages/kernel/src/index.ts'
import { operations } from '../../packages/work/src/index.ts'
import { fixture, id } from './flow.ts'
import { workspace } from './workspace.ts'

export const helper = {
  kind: 'agent',
  name: 'helper',
  instructions: 'Help the operator. Never decide for them.',
  model: 'default',
  tools: {
    operations: [
      'run.start',
      'run.show',
      'run.preview',
      'run.list',
      'approval.decide',
      'confirmation.decide',
      'change.publish',
      'change.propose',
    ],
    functions: ['refund_order'],
  },
}
export function delegatedWorkspace() {
  const files = workspace()
  files.support.allows.push({ may: ['agent.use'], on: ['agent/helper'] })
  files.finance.allows.push({ may: ['agent.use'], on: ['agent/helper'] })
  return { ...files, helper }
}

// The model/session adapter is a fixture here. The operation registry,
// approvals, receiver and durable dispatch come from the actual server.
export async function delegated(files: Record<string, unknown> = delegatedWorkspace()) {
  const f = await fixture(true, files)
  const invoke = registry(f.app.pool, operations(new Map(Object.entries(f.accounts)), true))
  const as = (person = 'maya', grant: string | null = null): Delegation => ({
    person,
    agent: 'helper',
    grant,
  })
  const call = (op: string, input: unknown, key?: string, identity = as()) =>
    invoke(identity, op, input, key ? { key } : {})
  const start = async (input: unknown, key?: string, identity = as()) => {
    const reply = await call('run.start', input, key, identity)
    assert.ok(reply.ok, JSON.stringify(reply))
    return id(reply.result)
  }
  async function external(person: string, ops: string[], functions = ['refund_order']) {
    const grant = randomUUID()
    await f.app.pool.query(
      `insert into agent_grant(id,person,agent,client,operations,functions,expires_at)
      values($1,$2,'helper','test_client',$3,$4,clock_timestamp()+interval '1 hour')`,
      [grant, person, ops, functions],
    )
    return as(person, grant)
  }
  return { ...f, as, external, agentCall: call, agentStart: start }
}
