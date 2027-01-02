import {
  delegate,
  mayCall,
  Refusal,
  requireAccess,
  type Delegate,
  type Tx,
  type Workspace,
} from '@hydro/kernel'
import { fingerprint, retention } from './connector.ts'
import { matchAllowance } from './allowance.ts'
import { requirements } from './definition.ts'
import { recheckRow } from './record-source.ts'
import { isActive } from './gates.ts'
import type { Accounts } from './connector.ts'
import type { Sources } from './pipeline.ts'
import type { Run } from './store.ts'

export type Resources = { accounts: Accounts; sources: Sources }

// Use the initiating authority, never the respondent. Check before
// collecting information as well as before each delivery attempt.
export async function authorizeAction(
  tx: Tx,
  run: Run,
  workspace: Workspace,
  resources: Resources,
  trace: string,
  lockRecord = true,
) {
  const { accounts } = resources
  const { intent, owner } = run
  const account = accounts.get(intent.account)
  if (!account || fingerprint(account.origin) !== run.endpoint) throw new Refusal('blocked')
  if (!run.service && !(await isActive(tx, owner))) throw new Refusal('forbidden')
  let covered = false
  let agent: Delegate | undefined
  if (run.agent) {
    agent = await delegate(tx, workspace, {
      person: owner,
      agent: run.agent,
      grant: run.agent_grant,
    })
    requireAccess(mayCall(agent, run.parent ? 'run.rerun' : 'run.start', intent.function))
    covered =
      run.allowance !== null &&
      run.allowance ===
        (await matchAllowance({ tx, workspace, person: owner, agent }, intent, run.endpoint))
  }
  const subject = run.service ? { service: run.service } : owner
  const { approvals: groups, confirm } = requirements(
    workspace,
    subject,
    'function/' + intent.function,
    intent.action,
    intent.connection,
    intent.account,
    {
      subject,
      caller: run.service ? 'service' : run.agent ? 'agent' : 'person',
      canUndo: run.undo_action !== null,
      input: intent.input,
    },
    Boolean(intent.code?.network?.length),
  )
  const caller = { tx, workspace, person: owner, trace, ...(agent && { agent }) }
  if (intent.row) {
    if (run.service) throw new Refusal('blocked')
    await recheckRow(caller, intent.row, lockRecord)
  }
  return {
    groups,
    confirm,
    covered,
    remembered: retention(run.remembered, account.rememberedSeconds),
  }
}
