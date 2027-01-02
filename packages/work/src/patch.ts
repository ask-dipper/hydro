import { isDeepStrictEqual } from 'node:util'
import {
  approvalGroups,
  name,
  object,
  Refusal,
  Type,
  type Snapshot,
  type Static,
  type Workspace,
} from '@dipper/kernel'
import { definitions } from './definition.ts'

export const version = Type.String({ pattern: '^[a-f0-9]{40}([a-f0-9]{24})?$' })
export const address = Type.String({ pattern: '^[a-z][a-z0-9_]{0,62}/[a-z][a-z0-9_]{0,62}$' })
const entry = Type.Object({ kind: name, name })
export const patch = object({
  base: version,
  put: Type.Optional(Type.Array(entry, { maxItems: 64 })),
  remove: Type.Optional(Type.Array(address, { maxItems: 64 })),
})
const optional = Type.Union([entry, Type.Null()])
export const edit = object({ target: address, before: optional, after: optional })
type Edit = Static<typeof edit>
const key = (v: Static<typeof entry>) => v.kind + '/' + v.name
const reject = () => {
  throw new Refusal('invalid_input')
}

// Preserve both sides for a stable review even if another version is published.
// Do not accept duplicate instructions, no-ops, or edits to installed overlap
// contracts: a second definition of "same order" could bypass a live hold.
export function diff(base: Snapshot, request: Static<typeof patch>): Edit[] {
  if (base.revision !== request.base) throw new Refusal('stale')
  const old = new Map(base.definitions.map((d) => [key(d), d]))
  const edits: Edit[] = []
  for (const after of request.put ?? []) {
    const target = key(after)
    edits.push({ target, before: old.get(target) ?? null, after })
  }
  for (const target of request.remove ?? [])
    edits.push({ target, before: old.get(target) ?? null, after: null })
  if (!edits.length || new Set(edits.map((e) => e.target)).size !== edits.length) reject()
  for (const { target, before, after } of edits) {
    if (isDeepStrictEqual(before, after)) reject()
    if (before && target.startsWith('test_action/')) throw new Refusal('blocked')
  }
  return edits.sort((a, b) => (a.target < b.target ? -1 : 1))
}

export function apply(base: Snapshot, edits: Edit[]) {
  const next = new Map(base.definitions.map((d) => [key(d), d]))
  for (const { target, before, after } of edits) {
    if (!isDeepStrictEqual(next.get(target) ?? null, before)) throw new Refusal('stale')
    if (after === null) next.delete(target)
    else {
      if (key(after) !== target) throw new Refusal('invalid_input')
      next.set(target, after)
    }
  }
  const items = [...next.values()]
  if (items.length > 256 || Buffer.byteLength(JSON.stringify(items)) > 1024 * 1024) reject()
  try {
    return definitions({ revision: base.revision, definitions: items })
  } catch {
    throw new Refusal('invalid_input')
  }
}

export const root = 'workspace/current'
// Only plain functions qualify for ordinary publishing. Default new kinds to
// protected, including connections and definitions with delegation authority.
export function sensitive(edits: Edit[]) {
  // Only an administrator may ask another person for data, change where
  // their reply goes, or remove such a step. Treat both sides alike.
  const plain = (entry: Edit['before']) =>
    entry === null ||
    (!('outputs' in entry) &&
      !('acts_on' in entry) &&
      'steps' in entry &&
      Array.isArray(entry.steps) &&
      entry.steps.length === 1)
  return edits.some((e) => !e.target.startsWith('function/') || !plain(e.before) || !plain(e.after))
}

export function canPublish(workspace: Workspace, person: string, edits: Edit[]) {
  if (sensitive(edits)) return workspace.inGroup(person, 'group/admins')
  return (
    workspace.allows(person, 'change.publish', root) ||
    edits.every((e) => workspace.allows(person, 'change.publish', e.target))
  )
}

export function required(workspace: Workspace, edits: Edit[]) {
  const recipients = new Set<string>()
  for (const target of [root, ...edits.map((e) => e.target)]) {
    for (const { rule } of workspace.policies('change.publish', target)) {
      if ('block' in rule) throw new Refusal('blocked')
      for (const g of approvalGroups(rule)) recipients.add(g)
    }
  }
  return [...recipients].sort()
}
