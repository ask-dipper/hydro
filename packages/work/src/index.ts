import { describeFunction, listFunctions, searchContext, showContext } from './guidance.ts'
import { preview } from './preview.ts'
import { type Accounts } from './connector.ts'
import { previewBuild, startBuild, showDataset } from './build.ts'
import { datasetRows } from './dataset-rows.ts'
import type { Sources } from './pipeline.ts'
import { records } from './records.ts'
import { snapshot, recordTotal } from './record-total.ts'
export { recordCopy } from './record-total.ts'
import { planReport } from './warehouse-plan.ts'
import { warehouseComparison } from './warehouse-comparison.ts'
export type { Sources } from './pipeline.ts'
import { testConnection, verifyConnection, type Probes } from './connection.ts'
import { propose, showChange, publish, decideChange } from './changes.ts'
import { listAllowances, revokeAllowance } from './allowance.ts'
import { showBudget } from './budget.ts'
import { answerInput } from './input.ts'
import { inbox, decide } from './inbox.ts'
import { start, show, cancel, rerun } from './requests.ts'
import { action, lookup, settle, undo } from './settlement.ts'
import { listRoutines, fireRoutine, authorizeRoutine } from './routine.ts'
import { listRuns, listEvents, trace } from './history.ts'

export { checkRoutines, installRoutines } from './routine.ts'
export { migrateWork } from './store.ts'
export { quarantine, pendingRecovery, recoveryOperations, type Recovery } from './recovery.ts'
export { advance } from './advance.ts'
export { suspendWork } from './suspend.ts'
export { publishNext } from './publication.ts'
export { type Account, type Accounts, type ConnectorAccount } from './connector.ts'
export {
  type Probes,
  type Probe,
  type WarehouseTotals,
  warehouseStatus,
  type WarehouseState,
} from './connection.ts'
export { checkContracts, definitions } from './definition.ts'

export function operations(
  accounts: Accounts,
  publishing = false,
  probes: Probes = new Map(),
  sources: Sources = new Map(),
) {
  return [
    listFunctions,
    describeFunction,
    searchContext,
    showContext,
    preview,
    testConnection(accounts, probes),
    verifyConnection(probes),
    planReport,
    warehouseComparison(probes),
    ...records,
    snapshot,
    recordTotal(probes),
    previewBuild(sources),
    startBuild(sources),
    showDataset(sources),
    datasetRows(sources),
    listRoutines,
    authorizeRoutine,
    fireRoutine(accounts),
    propose,
    showChange,
    decideChange,
    publish(publishing),
    start(accounts),
    show,
    listRuns,
    listEvents,
    trace,
    cancel,
    rerun(accounts),
    action,
    lookup(accounts),
    settle,
    undo(accounts),
    inbox({ accounts, sources }),
    answerInput({ accounts, sources }),
    decide('approval'),
    decide('confirmation'),
    listAllowances,
    revokeAllowance,
    showBudget,
  ]
}
