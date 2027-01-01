import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { checked, name, object, Type, type Static } from '@dipper/kernel'
import { orderStream, warehouseConnector, type OrderReader } from '@dipper/connectors'
import { recordCopy, type Probe, type WarehouseState } from '@dipper/work'

import { exits, warehouse, request, totals } from './warehouse.ts'
const shop = object({ host: Type.String(), token: Type.String(), shopId: Type.String() })
const shops = Type.Record(name, shop, { additionalProperties: false, maxProperties: 32 })
const warehouses = Type.Record(name, warehouse, { additionalProperties: false, maxProperties: 1 })

// Hosts and credentials come from the operator, never a workspace or operation input.
export function readers(shopConfig?: string, warehouseConfig?: string) {
  const probes = new Map<string, Probe>()
  const sources = new Map<string, { reader: OrderReader; shopId: string }>()
  for (const [account, options] of Object.entries(checked(shops, JSON.parse(shopConfig ?? '{}')))) {
    const reader = orderStream.open({ ...options, deadlineMs: 8000 })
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
  return { probes, sources }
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
