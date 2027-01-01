/**
 * Runs fixed, read-only SQL on Snowflake for trusted platform code. This is the only package that
 * uses snowflake-sdk. See docs/architecture/tool-stack.md#data.
 *
 * It does not authorize callers, compile queries or accept SQL written by people or agents.
 */
import { loadDriver } from './driver.ts'
import { summary, type Pair } from './summary.ts'
import { preflight, type ProbeTable } from './preflight.ts'
import { recordTotal, type RecordSource } from './record-total.ts'
import { openSession, type WarehouseOptions, type WarehouseSession } from './session.ts'

export { type ProbeTable } from './preflight.ts'
export {
  type Bind,
  type Cell,
  type Query,
  type QueryResult,
  WarehouseError,
  type WarehouseErrorCode,
  type WarehouseOptions,
  type WarehouseSession,
} from './session.ts'

/** Signs in, drops secondary roles and checks the session is the one asked for. */
export const openWarehouse = (options: WarehouseOptions): Promise<WarehouseSession> =>
  openSession(options, loadDriver)

/** Whether one fixed table has a row. Fails unless identity, read and sign-out are all confirmed. */
export const preflightWarehouse = (options: WarehouseOptions, table: ProbeTable) =>
  preflight(options, table, loadDriver)

/** Exact amounts without row data. No publication or freshness guarantee. */
export const warehouseSummary = (options: WarehouseOptions, table: ProbeTable, days: Pair) =>
  summary(options, table, days, loadDriver)

/** The total of the current record copy in one test schema, with every record behind it. */
export const warehouseRecordTotal = (options: WarehouseOptions, source: RecordSource) =>
  recordTotal(options, source, loadDriver)
