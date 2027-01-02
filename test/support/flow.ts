import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { headless, result, success } from './headless.ts'
import { shop } from './shop.ts'
import { person, workspace } from './workspace.ts'

export async function until<T>(
  read: () => Promise<T>,
  matches: (value: T) => boolean,
  timeout = 16000,
): Promise<T> {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = await read()
    if (matches(value)) return value
    assert.ok(Date.now() < deadline, 'Timed out; last observed: ' + JSON.stringify(value))
    await delay(75)
  }
}
export function field(value: unknown, key: string) {
  assert.ok(typeof value === 'object' && value !== null && key in value)
  const props: Record<string, unknown> = Object.fromEntries(Object.entries(value))
  return props[key]
}
export function id(value: unknown, key = 'run') {
  const ref = field(value, key)
  assert.equal(typeof ref, 'string')
  assert.ok(typeof ref === 'string')
  return ref
}

export async function fixture(
  safe = true,
  files: Record<string, unknown> = workspace(),
  code?: string,
  preload?: string,
  extra?: Record<string, string>,
) {
  const app = await headless(code)
  const start = (first?: { revision: string; people: ReturnType<typeof person>[] }) =>
    app.start(accounts, preload, extra, first)
  const receiver = await shop({ deduplicate: safe })
  const accounts = {
    sandbox: {
      origin: receiver.origin,
      token: receiver.token,
      rememberedSeconds: safe ? 3600 : null,
    },
  }
  const users = {
    maya: person('maya'),
    sam: person('sam'),
    leo: person('leo'),
    admin: person('admin'),
  }
  const close = async () => {
    try {
      await app.close()
    } finally {
      await receiver.close()
    }
  }
  const login = async (actor: keyof typeof users) => {
    const p = users[actor]
    return success(await app.cli(actor, ['login', p.email, '--password-stdin'], p.password))
  }
  const call = (
    actor: keyof typeof users,
    op: string,
    input: unknown = {},
    key?: string,
    password?: string,
  ) =>
    app.cli(
      actor,
      [
        ...op.split('.'),
        '--input',
        JSON.stringify(input),
        ...(key ? ['--key', key] : []),
        ...(password !== undefined ? ['--password-stdin'] : []),
      ],
      password,
    )
  const get = async (actor: keyof typeof users, op: string, input?: unknown, key?: string) =>
    result(await call(actor, op, input, key))
  const show = (run: string, actor: keyof typeof users = 'maya') => get(actor, 'run.show', { run })
  const wait = (run: string, state: string, actor: keyof typeof users = 'maya') =>
    until(
      () => show(run, actor),
      (r) => field(r, 'state') === state,
    )
  const inbox = async (actor: keyof typeof users = 'sam') => {
    const items = await get(actor, 'inbox.list')
    assert.ok(Array.isArray(items))
    const list: unknown[] = items
    return list
  }
  const pending = async (run: string, actor: keyof typeof users = 'sam') => {
    const find = (items: unknown[]) =>
      items.find((item) => field(field(item, 'request'), 'run') === run)
    const items = await until(
      () => inbox(actor),
      (items) => find(items) !== undefined,
    )
    return find(items)
  }
  const decide = async (item: unknown, actor: keyof typeof users = 'sam', choice = 'approve') => {
    const request = field(item, 'request')
    const op = id(request, 'kind') + '.decide'
    return result(
      await call(actor, op, { id: id(request, 'id'), choice }, undefined, users[actor].password),
    )
  }
  const restart = async () => {
    await app.stop(true)
    await start()
  }
  try {
    const people = Object.values(users)
    // The upgrade proof starts from a release that predates `first`.
    const revision = code ? await app.install(files, people) : await app.prepare(files)
    await start(code ? undefined : { revision, people })
    await Promise.all([login('maya'), login('sam')])
    return {
      app,
      receiver,
      accounts,
      users,
      revision,
      login,
      call,
      get,
      show,
      wait,
      inbox,
      pending,
      decide,
      restart,
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}

/** Calls the API without the CLI, so nothing on the client side can tidy the request. */
export async function direct(
  f: Pick<Awaited<ReturnType<typeof fixture>>, 'app' | 'users'>,
  actor: 'maya' | 'sam',
) {
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(f.app.url + '/v1/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
    const reply: unknown = await response.json()
    return reply
  }
  const { email, password } = f.users[actor]
  const handle = id(await post('login', { email, password }), 'handle')
  return (path: string, body: unknown, headers: Record<string, string> = {}) =>
    post(path, body, { ...headers, authorization: 'Bearer ' + handle })
}
