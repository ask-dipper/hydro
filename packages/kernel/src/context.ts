import { checked, name, object, Type, type Static, type TSchema } from './schema.ts'
import type { Workspace } from './workspace.ts'

// About 2,000 tokens beside every result. Any one summary fits, so nothing visible arrives as only a count.
const limit = 8192

const list = <S extends TSchema>(item: S) => Type.Array(item, { minItems: 1, uniqueItems: true })
const text = (maxLength: number) => Type.String({ maxLength, pattern: '\\S' })
const address = (kinds: string) => Type.String({ pattern: `^(${kinds})/[a-z][a-z0-9_]{0,62}$` })
const date = Type.String({ pattern: '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$' })
// An address, or a prefix ending in one star. Context cannot attach to other context.
const attachment = Type.String({
  maxLength: 200,
  pattern: '^(?!context/)[a-z][a-z0-9_]*/([a-z0-9][a-z0-9_.-]*\\*?|\\*)$',
})

// A field we cannot evaluate must fail validation. Ignoring it would deliver the
// context more widely than its author asked for.
export const contextDefinition = object({
  kind: Type.Literal('context'),
  name,
  title: text(120),
  summary: text(500),
  type: Type.Union([Type.Literal('fact'), Type.Literal('guidance'), Type.Literal('event')]),
  text: text(20_000),
  attach: Type.Optional(
    Type.Object(
      {
        to: Type.Optional(list(attachment)),
        operations: Type.Optional(
          list(Type.String({ pattern: '^[a-z][a-z0-9_]*\\.[a-z][a-z0-9_]*$' })),
        ),
        who: Type.Optional(list(address('person|group|agent'))),
      },
      { additionalProperties: false, minProperties: 1 },
    ),
  ),
  deliver: Type.Optional(
    Type.Union([Type.Literal('summary'), Type.Literal('full'), Type.Literal('search_only')]),
  ),
  visible_to: Type.Optional(list(address('person|group'))),
  owner: Type.Optional(address('person|group')),
  review_by: Type.Optional(date),
})
type Context = Static<typeof contextDefinition>

const item = object({
  address: Type.String(),
  title: Type.String(),
  summary: Type.String(),
  text: Type.Optional(Type.String()),
  outdated: Type.Optional(Type.Literal(true)),
})
export const guidance = object({ items: Type.Array(item), more: Type.Integer({ minimum: 0 }) })

export interface ContextRequest {
  // Bare names, as in Call.person. The agent acts for the person and adds no access.
  person: string
  agent?: string
  operation: string
  // What the operation names or reads directly.
  targets: string[]
  // Current access to one exact address. Return false for an object that does not exist.
  canRead: (target: string) => boolean
  // YYYY-MM-DD
  today: string
  // Finds context by its words instead of by its attachments.
  search?: string
}

function isPerson(workspace: Workspace, person: string, who: string) {
  return who === 'person/' + person || workspace.inGroup(person, who)
}

export function mayReadContext(workspace: Workspace, request: ContextRequest, context: Context) {
  const { person, canRead } = request
  return (
    (context.visible_to?.some((who) => isPerson(workspace, person, who)) ?? true) &&
    // Automatic delivery has nobody to ask, so any policy here withholds the context.
    workspace.policies('context.read', 'context/' + context.name).length === 0 &&
    (context.attach?.to ?? []).every((to) => to.endsWith('*') || canRead(to))
  )
}

// Null when irrelevant. Higher is more specific: address, pattern, whole kind, no object.
function relevance(workspace: Workspace, request: ContextRequest, readable: string[], c: Context) {
  const { attach } = c
  if (!attach || c.deliver === 'search_only') return null
  if (attach.operations && !attach.operations.includes(request.operation)) return null
  const acting = (who: string) =>
    isPerson(workspace, request.person, who) ||
    (request.agent !== undefined && who === 'agent/' + request.agent)
  if (attach.who && !attach.who.some(acting)) return null
  if (!attach.to) return 0
  const matched = attach.to.filter((to) =>
    to.endsWith('*')
      ? readable.some((target) => target.startsWith(to.slice(0, -1)))
      : readable.includes(to),
  )
  if (!matched.length) return null
  return Math.max(...matched.map((to) => (to.endsWith('/*') ? 1 : to.endsWith('*') ? 2 : 3)))
}

// Null unless every word appears. Higher is a better fit: title, summary, body.
function fit(search: string, c: Context) {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return null
  const fields = [`context/${c.name} ${c.title}`, c.summary, c.text]
  for (let used = 1; used <= fields.length; used++) {
    const seen = fields.slice(0, used).join('\n').toLowerCase()
    if (words.every((word) => seen.includes(word))) return fields.length - used
  }
  return null
}

function deliver(found: Context[], today: string): Static<typeof guidance> {
  const items: Static<typeof item>[] = []
  let used = 0
  let full = true
  for (const c of found) {
    const summary = {
      address: 'context/' + c.name,
      title: c.title,
      summary: c.summary,
      ...(c.review_by !== undefined && c.review_by < today && { outdated: true as const }),
    }
    const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
    const whole = { ...summary, text: c.text }
    const wanted = c.deliver === 'full'
    if (wanted && used + size(whole) > limit) full = false
    const next = wanted && full ? whole : summary
    if (used + size(next) > limit) break
    used += size(next)
    items.push(next)
  }
  return { items, more: found.length - items.length }
}

// Drop what the caller may not read before ranking, sizing or counting. Any later
// and the result would reveal that hidden context exists.
export function matchingContext(
  workspace: Workspace,
  request: ContextRequest,
): Static<typeof guidance> {
  const { search } = request
  const readable = request.targets.filter((target) => request.canRead(target))
  const found = workspace.snapshot.definitions
    .filter((definition) => definition.kind === 'context')
    .map((definition) => checked(contextDefinition, definition))
    .filter((context) => mayReadContext(workspace, request, context))
    .flatMap((context) => {
      const rank =
        search === undefined
          ? relevance(workspace, request, readable, context)
          : fit(search, context)
      return rank === null ? [] : [{ context, rank }]
    })
    .sort((a, b) => b.rank - a.rank || (a.context.name < b.context.name ? -1 : 1))
  return deliver(
    found.map(({ context }) => context),
    request.today,
  )
}
