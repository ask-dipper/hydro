import { orderStream } from '@dipper/connectors'
import { isDay } from '@dipper/calendar'
import { current } from '@dipper/publication'
import {
  mayCall,
  name,
  object,
  operation,
  Refusal,
  requireAccess,
  rows,
  Type,
  uuid,
  type Subject,
  type Workspace,
} from '@dipper/kernel'
import { inspection } from './build.ts'
import { date, type Sources } from './pipeline.ts'
import { version as revision } from './patch.ts'
import { maybeText } from './store.ts'

function allow(workspace: Workspace, actor: Subject, op: string, target: string) {
  requireAccess(workspace.allows(actor, op, target))
  if (workspace.policies(op, target).length) throw new Refusal('blocked')
}

// Keep the complete reply within the agent's 16 KiB tool limit. Order
// IDs, channels and decimals are bounded when the test load publishes.
const pageSize = 25
const key = Type.String({ pattern: orderStream.keyPattern })
const entry = object({
  id: key,
  processed_at: Type.String(),
  updated_at: Type.String(),
  cancelled_at: maybeText,
  channel: name,
  subtotal: Type.String({ pattern: '^-?[0-9]{1,20}\\.[0-9]{10}$' }),
  currency: Type.String({ pattern: '^[A-Z]{3}$' }),
})
const coverage = object({
  run: uuid,
  source: uuid,
  revision,
  observed_at: Type.String(),
  stale: Type.Boolean(),
  rows: Type.Integer(),
})
const utc = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`

/** Inspect one immutable day of the current publication. Not a metric. */
export function datasetRows(sources: Sources) {
  return operation({
    name: 'dataset.rows',
    description:
      'Read up to 25 test orders for a loaded day, including cancellations. Requires full dataset and source access and dataset.show. Copy its publication. Pass next as after for another page. This is not a metric.',
    effect: 'read',
    delegation: 'operation',
    input: object({
      dataset: name,
      publication: uuid,
      day: date,
      after: Type.Optional(key),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: pageSize })),
    }),
    output: object({
      governed: Type.Literal(false),
      dataset: name,
      publication: uuid,
      day: date,
      timezone: Type.String(),
      currency: Type.String(),
      ...coverage.properties,
      orders: Type.Array(entry, { maxItems: pageSize }),
      next: Type.Union([key, Type.Null()]),
    }),
    async authorize(call, { dataset, publication, day }) {
      const { tx, workspace, person, agent } = call
      const { target, contract, link, hours } = inspection(call, dataset, sources)
      requireAccess(!agent || mayCall(agent, 'dataset.show'))
      // This grant exposes individual orders, never infer it from access to totals.
      requireAccess(workspace.explicit(person, 'dataset.rows', target))
      allow(workspace, person, 'dataset.rows', target)
      allow(workspace, person, 'dataset.query', target)
      allow(workspace, person, orderStream.operation, link)
      if (!isDay(day)) throw new Refusal('invalid_input')
      const active = await current(tx, dataset, contract.producer)
      if (!active || active.account !== contract.account || publication !== active.id)
        throw new Refusal('stale')
      const [loaded] = await rows(
        tx,
        coverage,
        `
        select d.source,p.run,p.revision,d.orders as rows,
          to_char(d.observed_at at time zone 'UTC',${utc}) as observed_at,
          d.observed_at+$3*interval '1 hour'<statement_timestamp() as stale
        from publication_day d join publication p on p.id=d.source
        where d.publication=$1 and d.day=$2`,
        [publication, day, hours],
      )
      if (!loaded) throw new Refusal('not_loaded')
      // The build's readers need not be allowed to inspect orders. A
      // page read has its own audit trail, not an event on the build.
      return { target, loaded, contract }
    },
    async execute(
      { tx },
      { dataset, publication, day, limit = pageSize, after },
      { loaded, contract },
    ) {
      // Always pass the exact publication, never "the latest" to the second
      // query. A new build cannot splice a correction into this page.
      const list = await rows(
        tx,
        entry,
        `
        select id,channel,subtotal::text,currency,
          to_char(processed_at at time zone 'UTC',${utc}) as processed_at,
          to_char(updated_at at time zone 'UTC',${utc}) as updated_at,
          to_char(cancelled_at at time zone 'UTC',${utc}) as cancelled_at
        from publication_order
        where publication=$1 and day=$2 and ($3::text is null or id collate "C">$3)
        order by id collate "C" limit $4`,
        [publication, day, after ?? null, limit + 1],
      )
      const orders = list.slice(0, limit)
      return {
        governed: false as const,
        dataset,
        publication,
        day,
        timezone: contract.timezone,
        currency: contract.currency,
        ...loaded,
        orders,
        next: list.length > limit ? (orders.at(-1)?.id ?? null) : null,
      }
    },
  })
}
