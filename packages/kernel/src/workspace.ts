import { Errors, type ValueError } from '@sinclair/typebox/errors'
import { one, rows, type Tx } from './db.ts'
import { Refusal } from './error.ts'
import { Type, name, checked, object, type Static, type TSchema } from './schema.ts'

const list = <S extends TSchema>(item: S) => Type.Array(item, { minItems: 1, uniqueItems: true })
const address = (kind: string) => Type.String({ pattern: '^' + kind + '/[a-z][a-z0-9_]{0,62}$' })
const permission = Type.String({ pattern: '^[a-z][a-z0-9_]*\\.([a-z][a-z0-9_]*|\\*)$' })
const targets = Type.Array(
  Type.String({
    pattern: '^([a-z][a-z0-9_]*/([a-z][a-z0-9_]*|\\*)|metric/[a-z][a-z0-9_]*\\.[a-z][a-z0-9_]*)$',
  }),
  {
    minItems: 1,
  },
)

function matchesPattern(pattern: string, value: string): boolean {
  if (pattern === value) return true
  if (pattern.endsWith('.*')) return value.startsWith(pattern.slice(0, -1))
  if (pattern.endsWith('/*')) return value.startsWith(pattern.slice(0, -1))
  return false
}

export const service = object({
  kind: Type.Literal('service'),
  name,
  title: Type.String({ minLength: 1, maxLength: 160 }),
  owner: address('group'),
})
export type Subject = string | { service: string }
const group = object({
  kind: Type.Literal('group'),
  name,
  title: Type.Optional(Type.String({ minLength: 1, maxLength: 160 })),
  owner: Type.Optional(Type.Union([address('person'), address('group')])),
  members: Type.Array(Type.Union([address('person'), address('service')]), { uniqueItems: true }),
  allows: Type.Array(
    object({
      may: Type.Array(permission, { minItems: 1 }),
      on: targets,
      can_undo: Type.Optional(Type.Literal(true)),
    }),
  ),
})
const groups = list(address('group'))
const datasetShape = Type.Object({ columns: Type.Object({}) })
const visibility = {
  kind: Type.Literal('policy'),
  name,
  who: Type.Optional(groups),
  except: Type.Optional(groups),
}
const hide = Type.Union([
  object({
    ...visibility,
    hide: list(Type.String({ pattern: '^dataset/[a-z][a-z0-9_]{0,62}\\.[a-z][a-z0-9_]{0,62}$' })),
  }),
  object({ ...visibility, hide: list(address('dataset')), rows: object({ channel: name }) }),
])
const numberBound = object({
  gt: Type.Optional(Type.Number()),
  gte: Type.Optional(Type.Number()),
  lt: Type.Optional(Type.Number()),
  lte: Type.Optional(Type.Number()),
})
const guardWhen = object({
  can_undo: Type.Optional(Type.Boolean()),
  caller: Type.Optional(
    Type.Union([Type.Literal('person'), Type.Literal('agent'), Type.Literal('service')]),
  ),
  input: Type.Optional(
    Type.Record(name, Type.Union([Type.Number(), Type.String(), numberBound]), {
      additionalProperties: false,
      minProperties: 1,
      maxProperties: 8,
    }),
  ),
})
const guard = object({
  kind: Type.Literal('policy'),
  name,
  applies_to: Type.Array(permission, { minItems: 1 }),
  on: targets,
  who: Type.Optional(groups),
  except: Type.Optional(groups),
  when: Type.Optional(guardWhen),
  rule: Type.Union([
    object({ block: Type.Literal(true) }),
    object({ require_approval: Type.Union([address('group'), groups]) }),
    object({ require_confirmation: Type.Literal(true) }),
  ]),
})
export type PolicyContext = {
  subject?: Subject
  caller?: 'person' | 'agent' | 'service'
  canUndo?: boolean
  input?: Record<string, string | number>
}
export function approvalGroups(rule: Static<typeof guard>['rule']): string[] {
  if (!('require_approval' in rule)) return []
  return Array.isArray(rule.require_approval) ? rule.require_approval : [rule.require_approval]
}
export const policyDefinition = Type.Union([guard, hide])
const budgetThreshold = Type.Union([
  object({ at: Type.Integer({ minimum: 1, maximum: 100 }), notify: address('group') }),
  object({ at: Type.Integer({ minimum: 1, maximum: 100 }), require_approval: address('group') }),
  object({ at: Type.Integer({ minimum: 1, maximum: 100 }), stop: Type.Literal(true) }),
])
export const budgetDefinition = object({
  kind: Type.Literal('budget'),
  name,
  applies_to: list(Type.Union([address('group'), address('person'), address('service')])),
  action: permission,
  field: name,
  period: Type.Union([Type.Literal('daily'), Type.Literal('monthly')]),
  timezone: Type.String({ pattern: '^[A-Za-z][\\w+/-]*$' }),
  amount: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  currency: Type.Optional(Type.String({ pattern: '^[A-Z]{3}$' })),
  thresholds: Type.Array(budgetThreshold, { minItems: 1, maxItems: 8 }),
})
export type Budget = Static<typeof budgetDefinition>
const base = Type.Object({ kind: name, name })
const snapshot = object({
  revision: Type.String({ pattern: '^[a-f0-9]{40}([a-f0-9]{24})?$' }),
  definitions: list(base),
})
export type Snapshot = Static<typeof snapshot>

/**
 * What a validator is about to check: the shape of one definition against `schema`, or its
 * references and contracts. After a failure, the last one says where it happened.
 */
export type Check = { index: number; schema?: TSchema }
export type Observe = (check: Check) => void

/** Where a value first breaks its schema. The message describes the schema, never the value. */
export function shapeProblem(schema: TSchema, value: unknown) {
  const [first] = Errors(schema, value)
  return first && explain(first)
}
const parts = ({ path }: ValueError) =>
  path
    .split('/')
    .slice(1)
    .map((s) => s.replaceAll('~1', '/').replaceAll('~0', '~'))
// Explain the closest alternative of a union: fewest errors, then the deepest one.
function explain(problem: ValueError): { path: string[]; message: string } {
  const [best, next] = problem.errors
    .flatMap((branch) => {
      const [first, ...more] = branch
      return first ? [{ first, more: more.length, depth: parts(first).length }] : []
    })
    .sort((a, b) => a.more - b.more || b.depth - a.depth)
  if (!best) return { path: parts(problem), message: problem.message }
  if (best.more !== next?.more || best.depth !== next.depth) return explain(best.first)
  // Equally close, so do not guess which was meant. They may still agree on the place.
  const at = best.first.path === next.first.path ? best.first : problem
  return { path: parts(at), message: 'This matches none of the allowed forms' }
}
const who = object({ name })

export async function currentPerson(tx: Tx, identityId: string) {
  const [person] = await rows(
    tx,
    who,
    'select name from person where identity_id=$1 and active for share',
    [identityId],
  )
  if (!person) throw new Refusal('sign_in')
  return person.name
}

export class Workspace {
  readonly revision: string
  readonly snapshot: Snapshot
  readonly #objects = new Map<string, unknown>()
  readonly #groups: Static<typeof group>[] = []
  readonly #policies: Static<typeof guard>[] = []
  readonly #limits: Static<typeof hide>[] = []
  readonly #budgets: Budget[] = []

  constructor(data: Snapshot, observe?: Observe) {
    this.snapshot = data
    this.revision = data.revision
    for (const [index, item] of data.definitions.entries()) {
      const { kind, name } = checked(base, item)
      const key = kind + '/' + name
      if (this.#objects.has(key)) throw new Error('Duplicate definition')
      this.#objects.set(key, item)
      if (kind === 'group') {
        observe?.({ index, schema: group })
        this.#groups.push(checked(group, item))
      }
      if (kind === 'policy') {
        observe?.({ index, schema: policyDefinition })
        const rule = checked(policyDefinition, item)
        if ('hide' in rule) this.#limits.push(rule)
        else this.#policies.push(rule)
      }
      if (kind === 'budget') {
        observe?.({ index, schema: budgetDefinition })
        this.#budgets.push(checked(budgetDefinition, item))
      }
    }
  }
  get<S extends TSchema>(address: string, schema: S): Static<S> | undefined {
    const value = this.#objects.get(address)
    return value === undefined ? undefined : checked(schema, value)
  }
  groups(person: string): string[] {
    return [
      'group/everyone',
      ...this.#groups
        .filter((g) => g.members.includes('person/' + person))
        .map((g) => 'group/' + g.name),
    ]
  }
  // Initial setup can check for candidates before it has the list of accounts.
  hasAdminCandidate() {
    return this.#groups.some(
      (g) => g.name === 'admins' && g.members.some((m) => m.startsWith('person/')),
    )
  }
  inGroup(person: string, address: string): boolean {
    return (
      address === 'group/everyone' ||
      this.#groups.some(
        (g) => 'group/' + g.name === address && g.members.includes('person/' + person),
      )
    )
  }
  allows(
    subject: Subject,
    operation: string,
    target: string,
    context?: { canUndo?: boolean | undefined },
  ): boolean {
    if (typeof subject === 'string' && this.inGroup(subject, 'group/admins')) return true
    return this.explicit(subject, operation, target, context)
  }
  // Reading outside the dataset rules requires an actual named grant.
  explicit(
    subject: Subject,
    operation: string,
    target: string,
    context?: { canUndo?: boolean | undefined },
  ): boolean {
    if (typeof subject !== 'string' && !this.#objects.has('service/' + subject.service))
      return false
    return this.#groups.some((g) => {
      const member =
        typeof subject === 'string'
          ? this.inGroup(subject, 'group/' + g.name)
          : g.name !== 'admins' &&
            g.name !== 'everyone' &&
            g.members.includes('service/' + subject.service)
      return (
        member &&
        g.allows.some(
          (rule) =>
            (!rule.can_undo || context?.canUndo === true) &&
            rule.may.some((m) => matchesPattern(m, operation)) &&
            rule.on.some((o) => matchesPattern(o, target)),
        )
      )
    })
  }
  #member(subject: Subject, group: string) {
    if (group === 'group/everyone') return true
    if (typeof subject === 'string') return this.inGroup(subject, group)
    return this.#groups.some(
      (g) =>
        g.name !== 'admins' &&
        'group/' + g.name === group &&
        g.members.includes('service/' + subject.service),
    )
  }
  // Resolve all restrictions together, including for administrators.
  // A second group membership is not a second, unrestricted view.
  dataLimits(subject: Subject, target: string) {
    const member = (group: string) => this.#member(subject, group)
    const columns = new Set<string>()
    const hidden = new Set<string>()
    for (const p of this.#limits) {
      if ((p.who && !p.who.some(member)) || p.except?.some(member)) continue
      if ('rows' in p) {
        if (p.hide.includes(target)) hidden.add(p.rows.channel)
      } else {
        for (const path of p.hide)
          if (path.startsWith(target + '.')) columns.add(path.slice(target.length + 1))
      }
    }
    return { columns: [...columns].sort(), hiddenChannels: [...hidden].sort() }
  }
  policies(operation: string, target: string, context?: PolicyContext) {
    return this.#policies.filter((p) => {
      if (!p.applies_to.includes(operation) || !p.on.includes(target)) return false
      if (context?.subject !== undefined) {
        const { subject } = context
        const member = (g: string) => this.#member(subject, g)
        if ((p.who && !p.who.some(member)) || p.except?.some(member)) return false
      }
      if (p.when && context) {
        const { when } = p
        if (when.can_undo !== undefined && context.canUndo !== when.can_undo) return false
        if (when.caller !== undefined && context.caller !== when.caller) return false
        if (when.input) {
          for (const [field, cond] of Object.entries(when.input)) {
            const value = context.input?.[field]
            if (typeof cond === 'string' || typeof cond === 'number') {
              if (value !== cond) return false
            } else {
              if (typeof value !== 'number') return false
              if (cond.gt !== undefined && !(value > cond.gt)) return false
              if (cond.gte !== undefined && !(value >= cond.gte)) return false
              if (cond.lt !== undefined && !(value < cond.lt)) return false
              if (cond.lte !== undefined && !(value <= cond.lte)) return false
            }
          }
        }
      }
      return true
    })
  }
  budgets(subject?: Subject, action?: string): Budget[] {
    return this.#budgets.filter((b) => {
      if (action !== undefined && b.action !== action) return false
      if (subject === undefined) return true
      return b.applies_to.some((target) => {
        if (target.startsWith('group/')) return this.#member(subject, target)
        if (target.startsWith('person/'))
          return typeof subject === 'string' && target === 'person/' + subject
        return typeof subject !== 'string' && target === 'service/' + subject.service
      })
    })
  }
}

export async function activeAdmins(tx: Tx, workspace: Workspace) {
  const people = await rows(tx, who, 'select name from person where active')
  return people.filter((p) => workspace.inGroup(p.name, 'group/admins')).map((p) => p.name)
}

// One lock orders access changes with every decision to act. Never hold it across an outside call.
export async function currentWorkspace(tx: Tx, exclusive = false): Promise<Workspace> {
  return new Workspace(
    await one(
      tx,
      snapshot,
      'select revision,definitions from workspace ' + (exclusive ? 'for update' : 'for share'),
    ),
  )
}

export function validateSnapshot(
  raw: unknown,
  kinds: ReadonlyMap<string, TSchema>,
  observe?: Observe,
): Snapshot {
  const data = checked(snapshot, raw)
  const workspace = new Workspace(data, observe)
  // Check each shape before looking up any references. Otherwise a
  // malformed service can make a perfectly valid group look broken.
  for (const [index, item] of data.definitions.entries()) {
    if (item.kind === 'group' || item.kind === 'policy' || item.kind === 'budget') continue
    observe?.({ index })
    const schema = item.kind === 'service' ? service : kinds.get(item.kind)
    if (!schema) throw new Error('Unsupported definition kind')
    observe?.({ index, schema })
    checked(schema, item)
  }
  for (const [index, item] of data.definitions.entries()) {
    observe?.({ index })
    const { kind } = checked(base, item)
    if (kind === 'group') {
      const g = checked(group, item)
      if (g.name === 'everyone' && g.members.length)
        throw new Error('Cannot edit membership of everyone')
      for (const member of g.members) {
        if (
          member.startsWith('service/') &&
          (g.name === 'admins' || !workspace.get(member, service))
        )
          throw new Error('Invalid service membership')
      }
    } else if (kind === 'service') {
      const s = checked(service, item)
      if (!workspace.get(s.owner, group)) throw new Error('Missing service owner')
    } else if (kind === 'policy') {
      const policy = checked(policyDefinition, item)
      if ('hide' in policy) {
        for (const id of [...(policy.who ?? []), ...(policy.except ?? [])])
          if (id !== 'group/everyone' && !workspace.get(id, group))
            throw new Error('Missing visibility group')
        for (const path of policy.hide) {
          const [target, column] = path.split('.')
          const data = target && workspace.get(target, datasetShape)
          if (!data || (column && !Object.hasOwn(data.columns, column)))
            throw new Error('Missing visibility target')
        }
        continue
      }
      for (const id of [...(policy.who ?? []), ...(policy.except ?? [])])
        if (id !== 'group/everyone' && !workspace.get(id, group))
          throw new Error('Missing policy group')
      for (const g of approvalGroups(policy.rule))
        if (!workspace.get(g, group)) throw new Error('Missing approval group')
    } else if (kind === 'budget') {
      const b = checked(budgetDefinition, item)
      try {
        new Intl.DateTimeFormat('en', { timeZone: b.timezone })
      } catch {
        throw new Error('Invalid budget timezone')
      }
      for (const target of b.applies_to) {
        if (target.startsWith('group/') && target !== 'group/everyone') {
          if (!workspace.get(target, group)) throw new Error('Missing budget group')
        } else if (target.startsWith('service/')) {
          if (!workspace.get(target, service)) throw new Error('Missing budget service')
        }
      }
      for (const t of b.thresholds) {
        if ('notify' in t && !workspace.get(t.notify, group))
          throw new Error('Missing budget notify group')
        if ('require_approval' in t && !workspace.get(t.require_approval, group))
          throw new Error('Missing budget approval group')
      }
    }
  }
  return data
}
