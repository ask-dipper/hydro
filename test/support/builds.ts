import { workspace } from './workspace.ts'
import { shopify } from './shopify.ts'
import { fixture, id, until } from './flow.ts'
import { reportingWindow } from '../../packages/calendar/src/index.ts'

export const dayRange = (
  from: number,
  until = from - 1,
  asOf = Temporal.Now.instant().toString(),
) => {
  const today = Temporal.Instant.from(asOf).toZonedDateTimeISO('America/Denver').toPlainDate()
  return reportingWindow(
    today.subtract({ days: from }).toString(),
    today.subtract({ days: until }).toString(),
    'America/Denver',
  )
}
export function dataWorkspace() {
  const base = workspace()
  const source = {
    kind: 'connection',
    name: 'orders_source',
    account: 'demo',
    connector: 'shopify',
  }
  const orders = {
    kind: 'dataset',
    name: 'orders',
    grain: ['id'],
    time: 'processed_at',
    produced_by: 'function/load_orders',
    timezone: 'America/Denver',
    currency: 'USD',
    freshness: { expect_every: '24h' },
    columns: {
      id: { type: 'string' },
      processed_at: { type: 'timestamp' },
      updated_at: { type: 'timestamp' },
      cancelled_at: { type: 'timestamp' },
      channel: { type: 'string' },
      subtotal: { type: 'decimal' },
      currency: { type: 'string' },
    },
  }
  const load_orders = {
    kind: 'function',
    name: 'load_orders',
    effect: 'write',
    outputs: ['dataset/orders'],
    partition: { by: 'day' },
    steps: [{ id: 'read', operation: 'shopify.orders', connection: 'orders_source' }],
  }
  const operations = {
    kind: 'group',
    name: 'operations',
    members: ['person/maya'],
    allows: [
      { may: ['run.start'], on: ['function/load_orders'] },
      { may: ['shopify.orders', 'connection.test'], on: ['connection/orders_source'] },
      { may: ['dataset.build', 'dataset.inspect'], on: ['dataset/orders'] },
    ],
  }
  return { ...base, operations, orders_source: source, orders, load_orders }
}

export async function builds(
  files: Record<string, unknown> = dataWorkspace(),
  options?: { preload?: string },
) {
  const shop = await shopify()
  try {
    const preload = options?.preload
      ? 'data:text/javascript,' +
        encodeURIComponent(
          'import ' + JSON.stringify(options.preload) + ';import ' + JSON.stringify(shop.preload),
        )
      : shop.preload
    const f = await fixture(true, files, undefined, preload)
    const request = ({ from, until }: { from: string; until: string }) => ({
      function: 'load_orders',
      from,
      until,
    })
    const start = async (period: { from: string; until: string }, key?: string) =>
      id(await f.get('maya', 'dataset.build', request(period), key))
    const inspect = () => f.get('maya', 'dataset.show', { dataset: 'orders' })
    const pause = async (period: { from: string; until: string }, prior = 1) => {
      const before = shop.attempts.length
      for (let i = 0; i < prior; i++) shop.next('pass')
      shop.next('hold')
      const run = await start(period)
      await until(
        async () => shop.attempts.length,
        (n) => n >= before + prior + 1,
      )
      return run
    }
    return {
      ...f,
      shop,
      request,
      start,
      inspect,
      pause,
      async close() {
        shop.release()
        try {
          await f.close()
        } finally {
          await shop.close()
        }
      },
    }
  } catch (error) {
    await shop.close()
    throw error
  }
}
