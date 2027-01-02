import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { checked, name, object, Type, type Static } from '@dipper/kernel'
import {
  orderStream,
  ShopifyError,
  shopifyOrderRefund,
  shopifyOrderTag,
  warehouseConnector,
  type OrderReader,
  type ShopActions,
} from '@dipper/connectors'
import { recordCopy, type ConnectorAccount, type Probe, type WarehouseState } from '@dipper/work'

import { exits, warehouse, request, totals } from './warehouse.ts'
const shopToken = object({
  host: Type.String(),
  token: Type.String(),
  shopId: Type.String(),
  write: Type.Optional(Type.Boolean()),
})
const shopClient = object({
  host: Type.String(),
  clientId: Type.String(),
  clientSecret: Type.String(),
  shopId: Type.String(),
  write: Type.Optional(Type.Boolean()),
})
const shop = Type.Union([shopToken, shopClient])
const shops = Type.Record(name, shop, { additionalProperties: false, maxProperties: 32 })
const warehouses = Type.Record(name, warehouse, { additionalProperties: false, maxProperties: 1 })

const definiteRefusal = new Set(['input', 'rejected', 'denied', 'wrong_shop'])

function sameTags(a: string[], b: string[]) {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function dollarsToCents(amount: string): number {
  const match = /^(-)?(\d+)(?:\.(\d{1,2})\d*)?$/.exec(amount.trim())
  if (!match) return 0
  const sign = match[1] ? -1 : 1
  const whole = Number(match[2])
  const frac = Number((match[3] ?? '').padEnd(2, '0'))
  return sign * (whole * 100 + frac)
}

function shopifyActionAccount(host: string, client: ShopActions): ConnectorAccount {
  return {
    connector: 'shopify',
    origin: `https://${host}`,
    rememberedSeconds: null,
    async send(intent, key, attempt) {
      if (intent.action === shopifyOrderRefund.action) {
        const orderId = intent.input['order_id']
        const amountCents = intent.input['amount_cents']
        if (typeof orderId !== 'string' || typeof amountCents !== 'number')
          return { state: 'did_not_happen' }
        try {
          const refund = await client.refundOrder({
            orderId,
            amountCents,
            note: `hydro:${key}`,
            idempotencyKey: key,
          })
          return { state: 'happened', id: refund.id }
        } catch (error) {
          if (attempt === 1 && error instanceof ShopifyError && definiteRefusal.has(error.code))
            return { state: 'did_not_happen' }
          return { state: 'unknown' }
        }
      }
      if (intent.action !== shopifyOrderTag.action) throw new Error('Not a declared action')
      const orderId = intent.input['order_id']
      const tag = intent.input['tag']
      if (typeof orderId !== 'string' || typeof tag !== 'string') return { state: 'did_not_happen' }
      try {
        const before = await client.orderTags(orderId)
        if (!before.order) return attempt === 1 ? { state: 'did_not_happen' } : { state: 'unknown' }
        const beforeTags = before.order.tags
        if (beforeTags.includes(tag)) {
          return {
            state: 'happened',
            id: before.order.id,
            snapshot: {
              order_id: orderId,
              tag,
              added: false,
              before_tags: beforeTags,
              after_tags: beforeTags,
              updated_at: before.order.updatedAt,
            },
          }
        }
        const after = await client.addOrderTag({ orderId, tag })
        return {
          state: 'happened',
          id: after.id,
          snapshot: {
            order_id: orderId,
            tag,
            added: true,
            before_tags: beforeTags,
            after_tags: after.tags,
            updated_at: after.updatedAt,
          },
        }
      } catch (error) {
        if (attempt === 1 && error instanceof ShopifyError && definiteRefusal.has(error.code))
          return { state: 'did_not_happen' }
        return { state: 'unknown' }
      }
    },
    async lookup(intent, key) {
      const orderId = intent.input['order_id']
      if (typeof orderId !== 'string') throw new Error('Invalid lookup input')
      if (intent.action === shopifyOrderRefund.action) {
        const { order } = await client.orderRefunds(orderId)
        const expectedNote = `hydro:${key}`
        const matched = order?.refunds.find((r) => r.note === expectedNote) ?? null
        return {
          found: order !== null,
          order_id: orderId,
          total_refunded: order?.totalRefunded ?? null,
          refund_count: order?.refunds.length ?? 0,
          matched_refund_id: matched?.id ?? null,
          updated_at: order?.updatedAt ?? null,
        }
      }
      const tag = intent.input['tag']
      if (typeof tag !== 'string') throw new Error('Invalid lookup input')
      const { order } = await client.orderTags(orderId)
      return {
        found: order !== null,
        order_id: orderId,
        tags: order?.tags ?? [],
        tag_present: order?.tags.includes(tag) ?? false,
        updated_at: order?.updatedAt ?? null,
      }
    },
    async undo(intent, snapshot) {
      const orderId = intent.input['order_id']
      const tag = intent.input['tag']
      const expected = Array.isArray(snapshot['after_tags'])
        ? snapshot['after_tags'].filter((v): v is string => typeof v === 'string').toSorted()
        : null
      if (typeof orderId !== 'string' || typeof tag !== 'string' || !expected)
        return { state: 'did_not_happen' }
      if (snapshot['added'] === false) {
        return {
          state: 'drifted',
          expected,
          actual: expected,
          reason: 'tag_preexisted',
        }
      }
      try {
        const current = await client.orderTags(orderId)
        if (!current.order) {
          return { state: 'drifted', expected, actual: [], reason: 'order_missing' }
        }
        if (!sameTags(current.order.tags, expected)) {
          return {
            state: 'drifted',
            expected,
            actual: current.order.tags,
            reason: 'tags_changed',
          }
        }
        const removed = await client.removeOrderTag({ orderId, tag })
        return { state: 'happened', id: removed.id }
      } catch (error) {
        if (error instanceof ShopifyError && definiteRefusal.has(error.code))
          return { state: 'did_not_happen' }
        return { state: 'unknown' }
      }
    },
    async preflight(intent) {
      if (intent.action !== shopifyOrderRefund.action) return { provider_ids: [] }
      const orderId = intent.input['order_id']
      const amountCents = intent.input['amount_cents']
      if (typeof orderId !== 'string' || typeof amountCents !== 'number')
        return {
          provider_ids: [],
          ...(intent.eligible_when === 'shopify.refundable_balance' && {
            eligibility: { eligible: false, reason: 'Invalid refund input.' },
          }),
        }
      const { order } = await client.orderRefunds(orderId)
      const providerIds = order ? order.refunds.map((r) => r.id).toSorted() : []
      if (intent.eligible_when !== 'shopify.refundable_balance')
        return { provider_ids: providerIds }
      if (!order)
        return {
          provider_ids: providerIds,
          eligibility: { eligible: false, reason: 'Order not found in Shopify.' },
        }
      if (!order.saleTransaction)
        return {
          provider_ids: providerIds,
          eligibility: {
            eligible: false,
            reason: 'Order has no refundable payment transaction.',
            maximum_amount_cents: 0,
          },
        }
      const saleCents = dollarsToCents(order.saleTransaction.amount)
      const refundedCents = dollarsToCents(order.totalRefunded)
      const remaining = Math.max(0, saleCents - refundedCents)
      if (amountCents > remaining) {
        return {
          provider_ids: providerIds,
          eligibility: {
            eligible: false,
            reason: `Requested refund (${amountCents} cents) exceeds remaining refundable balance (${remaining} cents).`,
            maximum_amount_cents: remaining,
          },
        }
      }
      return {
        provider_ids: providerIds,
        eligibility: { eligible: true, maximum_amount_cents: remaining },
      }
    },
  }
}

// Hosts and credentials come from the operator, never a workspace or operation input.
export function readers(shopConfig?: string, warehouseConfig?: string) {
  const probes = new Map<string, Probe>()
  const sources = new Map<string, { reader: OrderReader; shopId: string }>()
  const writeAccounts = new Map<string, ConnectorAccount>()
  for (const [account, options] of Object.entries(checked(shops, JSON.parse(shopConfig ?? '{}')))) {
    if ('token' in options) {
      const reader = orderStream.open({
        host: options.host,
        token: options.token,
        shopId: options.shopId,
        deadlineMs: 8000,
      })
      sources.set(account, { reader, shopId: options.shopId })
      probes.set(orderStream.connector + '/' + account, {
        async check() {
          try {
            const { development, timezone, currency } = await reader.identity()
            return { ready: true, shop: { development, timezone, currency } }
          } catch {
            return { ready: false }
          }
        },
      })
      if (options.write) {
        const client = shopifyOrderTag.open({
          host: options.host,
          token: options.token,
          shopId: options.shopId,
          deadlineMs: 10_000,
        })
        writeAccounts.set(account, shopifyActionAccount(options.host, client))
      }
    } else {
      const client = shopifyOrderTag.open({
        host: options.host,
        clientId: options.clientId,
        clientSecret: options.clientSecret,
        shopId: options.shopId,
        deadlineMs: 10_000,
      })
      probes.set(orderStream.connector + '/' + account, {
        async check() {
          try {
            const { development, timezone, currency } = await client.identity()
            return { ready: true, shop: { development, timezone, currency } }
          } catch {
            return { ready: false }
          }
        },
      })
      if (options.write) writeAccounts.set(account, shopifyActionAccount(options.host, client))
    }
  }
  for (const [account, { probe, comparison, records, ...options }] of Object.entries(
    checked(warehouses, JSON.parse(warehouseConfig ?? '{}')),
  ))
    probes.set(
      warehouseConnector.connector + '/' + account,
      warehouseProbe(
        async (trace) => (await runCheck({ ...options, queryTag: trace })).code === exits.identity,
        probe &&
          (async (trace) => {
            const { code } = await runCheck({ ...options, probe, queryTag: trace })
            if (code !== exits.rows && code !== exits.empty) throw new Error('Preflight failed')
            return code === exits.rows
          }),
        comparison && {
          timezone: comparison.timezone,
          currency: comparison.currency,
          async read(trace, days) {
            const { source, currency } = comparison
            const result = await runCheck({
              ...options,
              queryTag: trace,
              comparison: { source, currency, ...days },
            })
            if (result.code !== exits.summary) throw new Error('Summary failed')
            return checked(totals, result.answer)
          },
        },
        records && recordReader(options, records),
      ),
    )
  return { probes, sources, writeAccounts }
}

function recordReader(
  options: Omit<Static<typeof warehouse>, 'probe' | 'comparison' | 'records'>,
  input: NonNullable<Static<typeof warehouse>['records']>,
): NonNullable<Probe['records']> {
  const { dataset, database, schema } = input
  return {
    dataset,
    async read(trace: string) {
      const result = await runCheck({
        ...options,
        queryTag: trace,
        records: { database, schema },
      })
      if (result.code !== exits.records) throw new Error('Copy read failed')
      return checked(recordCopy, result.answer)
    },
  }
}

// Never launch two drivers at once, whichever checks are asked for. Readiness expires
// after one minute, a workspace change or a server restart. Only the identity check
// sets it: a preflight answers its caller and leaves no evidence behind.
export function warehouseProbe(
  verify: (trace: string) => Promise<boolean>,
  preflight?: (trace: string) => Promise<boolean>,
  comparison?: Probe['comparison'],
  records?: Probe['records'],
): Probe {
  if (comparison) {
    // Fail startup for an invalid reporting zone, not a later query as if
    // the warehouse were down. Fixed offsets are not reporting zones.
    if (!/^[A-Za-z]/.test(comparison.timezone)) throw new Error('Expected a named timezone')
    new Temporal.ZonedDateTime(0n, comparison.timezone)
  }
  let active = false
  const alone = async <T>(work: () => Promise<T>) => {
    if (active) throw new Error('Warehouse check in progress')
    active = true
    try {
      return await work()
    } finally {
      active = false
    }
  }
  let last: { at: number; revision: string; ready: boolean } | undefined
  return {
    state(revision): WarehouseState {
      if (!last || last.revision !== revision || performance.now() - last.at >= 60_000)
        return 'unchecked'
      return last.ready ? 'ready' : 'unavailable'
    },
    check: (trace, revision) =>
      alone(async () => {
        const ready = await verify(trace).catch(() => false)
        last = { at: performance.now(), revision, ready }
        return { ready }
      }),
    ...(preflight && { hasRows: (trace: string) => alone(() => preflight(trace)) }),
    ...(records && {
      records: {
        dataset: records.dataset,
        read: (trace: string) => alone(() => records.read(trace)),
      },
    }),
    ...(comparison && {
      comparison: {
        ...comparison,
        read: (trace, days) => alone(() => comparison.read(trace, days)),
      },
    }),
  }
}

// Keep the SDK, provider output and credentials out of the server. Only
// comparisons and record totals have a private IPC channel. Require one reply *and*
// its specific success code after sign-out, never an early message alone.
function runCheck(
  input: Static<typeof request>,
): Promise<{ code: number | null; answer: unknown }> {
  return new Promise((resolve) => {
    const file = fileURLToPath(new URL('./warehouse.ts', import.meta.url))
    const ipc = Boolean(input.comparison || input.records)
    const child = spawn(process.execPath, [file], {
      env: { TMPDIR: process.env['TMPDIR'] },
      timeout: 12500,
      killSignal: 'SIGKILL',
      stdio: ipc ? ['pipe', 'ignore', 'ignore', 'ipc'] : ['pipe', 'ignore', 'ignore'],
    })
    let count = 0
    let answer: unknown
    let failed = false
    child.on('message', (message: unknown) => {
      count++
      answer = message
    })
    child.on('error', () => {
      failed = true
    })
    child.once('close', (code) =>
      resolve({
        code: failed || count !== (ipc ? 1 : 0) ? null : code,
        answer,
      }),
    )
    // Keep the one-driver reservation through an early stdin failure.
    child.stdin?.on('error', () => {
      failed = true
    })
    child.stdin?.end(JSON.stringify(input))
  })
}
