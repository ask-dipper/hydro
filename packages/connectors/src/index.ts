// The host binds capabilities to accounts. Importing the catalog never
// opens a connection or loads the isolated warehouse driver.
import { orders } from './shopify.ts'

export const orderStream = orders
export type OrderReader = ReturnType<typeof orderStream.open>
export const warehouseConnector = Object.freeze({ connector: 'snowflake' } as const)

// Only reviewed server bindings are eligible in workspace definitions.
// A raw loader on disk does not implicitly register a server connector.
export const standardConnectors = Object.freeze([orderStream, warehouseConnector] as const)
