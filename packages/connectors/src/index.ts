// The host binds capabilities to accounts. Importing the catalog never
// opens a connection or loads the isolated warehouse driver.
import { orders, shopifyAddTag, shopifyRefund } from './shopify.ts'

export const orderStream = orders
export type OrderReader = ReturnType<typeof orderStream.open>
export const shopifyOrderTag = shopifyAddTag
export const shopifyOrderRefund = shopifyRefund
export type {
  OrderRefundsLookup,
  OrderRefundsState,
  OrderTagsLookup,
  OrderTagsState,
  RefundEntry,
  ShopActions,
  ShopAuth,
} from './shopify.ts'
export { ShopifyError } from './shopify.ts'
export const warehouseConnector = Object.freeze({ connector: 'snowflake' } as const)

// Only reviewed server bindings are eligible in workspace definitions.
// A raw loader on disk does not implicitly register a server connector.
export const standardConnectors = Object.freeze([orderStream, warehouseConnector] as const)
export const standardActions = Object.freeze([shopifyOrderTag, shopifyOrderRefund] as const)
