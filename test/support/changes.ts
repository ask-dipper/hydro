import assert from 'node:assert/strict'
import { field, id, until, type fixture } from './flow.ts'
import { result } from './headless.ts'

type App = Awaited<ReturnType<typeof fixture>>
export type Actor = keyof App['users']
export type Patch = { put?: unknown[]; remove?: string[] }

export const revision = async (f: App, actor: Actor = 'admin') =>
  id(await f.get(actor, 'status'), 'workspace')

export async function propose(f: App, patch: Patch, actor: Actor = 'admin') {
  const base = await revision(f, actor)
  return id(await f.get(actor, 'change.propose', { base, ...patch }), 'change')
}

export function sign(f: App, actor: Actor, operation: string, input: unknown, key?: string) {
  return f.call(actor, operation, input, key, f.users[actor].password)
}

export async function published(f: App, change: string, actor: Actor = 'admin') {
  const view = await until(
    () => f.get(actor, 'change.show', { change }),
    (r) => field(r, 'state') !== 'publishing',
  )
  assert.partialDeepStrictEqual(view, { state: 'published', change })
  const version = id(view, 'revision')
  assert.equal(await revision(f, actor), version)
  assert.equal(await f.app.pinned(version), version)
  return version
}

export async function publish(f: App, patch: Patch, actor: Actor = 'admin') {
  const change = await propose(f, patch, actor)
  assert.deepEqual(result(await sign(f, actor, 'change.publish', { change })), { change })
  return published(f, change, actor)
}
