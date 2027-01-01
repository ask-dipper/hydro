import { mcpWorkspace } from './mcp.ts'
export const question = 'What were our sales yesterday? How does that compare to the previous week?'
export const plan = { measure: 'order_subtotal', day: 'yesterday', compare: 'prior_week' }
export function privateWorkspace() {
  const w = mcpWorkspace()
  w.helper.tools = { operations: ['warehouse.plan'], functions: [] }
  w.helper.instructions =
    'Sales means current non-cancelled order subtotals by processing date. For sales comparisons prepare one private warehouse_plan for yesterday vs the same weekday a week earlier. Explain what the comparison covers, that it is unfiltered and freshness is unknown. Only the person can open it. Never ask for results or make up amounts.'
  return {
    ...w,
    private_orders: {
      kind: 'connection',
      name: 'private_orders',
      connector: 'snowflake',
      account: 'demo',
    },
    readers: {
      kind: 'group',
      name: 'readers',
      members: ['person/maya', 'person/sam'],
      allows: [
        { may: ['warehouse.plan'], on: ['workspace/current'] },
        { may: ['warehouse.compare', 'connection.test'], on: ['connection/private_orders'] },
      ],
    },
  }
}
