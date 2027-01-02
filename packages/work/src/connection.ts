import { warehouseConnector } from '@dipper/connectors'
import {
  matches,
  name,
  object,
  outsideRead,
  Refusal,
  requireAccess,
  Type,
  type Workspace,
  type Static,
} from '@dipper/kernel'
import { smallReply, type Accounts } from './connector.ts'
import { connection } from './definition.ts'
import type { RecordCopy } from './record-total.ts'

const testTimeoutMs = 1000
const healthy = object({ ok: Type.Literal(true) })

// The test connector's one declared read. Callers and definitions cannot change the
// method, path or host. The bounded reply is checked locally, never passed on.
async function ready({ origin, token }: { origin: string; token: string }) {
  try {
    const response = await fetch(origin + '/status', {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(testTimeoutMs),
      headers: { Authorization: 'Bearer ' + token },
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      return false
    }
    return matches(healthy, await smallReply(response))
  } catch {
    return false
  }
}

const details = {
  ready: Type.Boolean(),
  shop: Type.Optional(
    object({ development: Type.Boolean(), timezone: Type.String(), currency: Type.String() }),
  ),
}
const report = object(details)
export type WarehouseState = 'ready' | 'unavailable' | 'unchecked' | 'not_configured'
export type Probe = {
  check(trace: string, revision: string): Promise<Static<typeof report>>
  state?(revision: string): WarehouseState
  // Only when the host chose a table to read. Rejects unless every step is confirmed.
  hasRows?(trace: string): Promise<boolean>
  records?: {
    dataset: string
    read(trace: string): Promise<RecordCopy>
  }
  comparison?: {
    timezone: string
    currency: string
    read(trace: string, days: { previous: Interval; yesterday: Interval }): Promise<WarehouseTotals>
  }
}
type Interval = { start: string; end: string }
export interface WarehouseTotals {
  previous: string | null
  yesterday: string | null
  statement: string
  observed_at: string
}
export type Probes = ReadonlyMap<string, Probe>

// Status is passive. A person without permission to test a warehouse
// cannot tell whether it exists. There is at most one warehouse binding.
export function warehouseStatus(
  workspace: Workspace,
  person: string,
  probes: Probes,
): WarehouseState {
  for (const item of workspace.snapshot.definitions) {
    if (item.kind !== 'connection') continue
    const target = 'connection/' + item.name
    if (
      !workspace.allows(person, 'connection.test', target) ||
      workspace.policies('connection.test', target).length
    )
      continue
    const binding = workspace.get(target, connection)
    if (binding?.connector !== warehouseConnector.connector) continue
    const state = probes.get(warehouseConnector.connector + '/' + binding.account)?.state
    if (state) return state(workspace.revision)
  }
  return 'not_configured'
}

export function testConnection(accounts: Accounts, probes: Probes) {
  return outsideRead({
    name: 'connection.test',
    input: object({ connection: name }),
    output: object({ connection: Type.String(), account: name, ...details }),
    authorize: ({ workspace, person, trace }, input) => {
      const target = 'connection/' + input.connection
      requireAccess(workspace.allows(person, 'connection.test', target))
      const binding = workspace.get(target, connection)
      requireAccess(binding !== undefined)
      // A test has no way to wait for approval, so any applicable policy stops it.
      if (workspace.policies('connection.test', target).length) throw new Refusal('blocked')
      const { account, connector } = binding
      const { revision } = workspace
      if (connector === 'test') {
        const receiver = accounts.get(account)
        if (!receiver || 'send' in receiver) throw new Refusal('blocked')
        return { target, account, check: async () => ({ ready: await ready(receiver) }) }
      }
      const probe = probes.get(connector + '/' + account)
      if (!probe) throw new Refusal('blocked')
      return { target, account, check: () => probe.check(trace, revision) }
    },
    read: async ({ target, account, check }) => ({
      connection: target,
      account,
      ...(await check()),
    }),
  })
}

// Signs in to a warehouse and reads the one table its host chose. The caller names
// only the connection. Any doubt is `unavailable`, never a partial answer.
export function verifyConnection(probes: Probes) {
  return outsideRead({
    name: 'connection.verify',
    description:
      'Check that a warehouse connection can read the table its host configured. has_rows is a diagnostic, not a governed metric. Use a saved analysis for business numbers.',
    input: object({ connection: name }),
    output: object({
      connection: Type.String(),
      account: name,
      verified: Type.Literal(true),
      has_rows: Type.Boolean(),
    }),
    authorize: ({ workspace, person, trace }, input) => {
      const target = 'connection/' + input.connection
      const needed = ['connection.test', 'connection.verify']
      requireAccess(needed.every((operation) => workspace.allows(person, operation, target)))
      const binding = workspace.get(target, connection)
      requireAccess(binding !== undefined)
      // As for a test, nothing here can wait for approval.
      if (needed.some((operation) => workspace.policies(operation, target).length))
        throw new Refusal('blocked')
      const { account, connector } = binding
      const probe =
        connector === warehouseConnector.connector
          ? probes.get(connector + '/' + account)
          : undefined
      if (!probe?.hasRows) throw new Refusal('blocked')
      return { target, account, hasRows: probe.hasRows.bind(probe, trace) }
    },
    read: async ({ target, account, hasRows }) => ({
      connection: target,
      account,
      verified: true as const,
      has_rows: await hasRows(),
    }),
  })
}
