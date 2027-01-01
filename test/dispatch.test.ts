import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { propose, publish, revision } from './support/changes.ts'
import { direct, field, fixture, id, until } from './support/flow.ts'
import { headless, refused, result } from './support/headless.ts'
import { shop, type Shop } from './support/shop.ts'
import { person, request, workspace } from './support/workspace.ts'

// Follow-up 17 for declared writes. Everything goes through the CLI or the HTTP API, and the
// evidence is what each receiver saw. Workspace code, custom network steps and browser steps are
// not supported yet, so the last two tests cover their refusal, not their isolation.

const base = workspace()
const elsewhere = {
  ...base.refund_order,
  steps: [{ id: 'refund', action: 'test.refund', connection: 'second' }],
}

/** Two accounts at separate receivers. Support may act on the first only. */
async function stores(t: TestContext) {
  const f = await fixture(true, {
    ...base,
    second: { ...base.shop, name: 'second', account: 'other' },
    refund_second: { ...elsewhere, name: 'refund_second' },
  })
  const other = await shop({ deduplicate: true })
  t.after(async () => {
    try {
      await f.close()
    } finally {
      await other.close()
    }
  })
  const accounts = {
    sandbox: f.accounts.sandbox,
    other: { origin: other.origin, token: other.token, rememberedSeconds: 3600 },
  }
  const restart = async (next = accounts, crash = false) => {
    await f.app.stop(crash)
    await f.app.start(next)
  }
  await restart()
  await f.login('admin')
  return { ...f, other, accounts, restart }
}
type Stores = Awaited<ReturnType<typeof stores>>

const sent = (key: string, input: unknown, authorized = true) => ({
  method: 'POST',
  path: '/actions/refund',
  authorized,
  hasCredential: true,
  key,
  body: input,
})
const accepted = (key: string, input: unknown, outside: unknown) => ({
  id: outside,
  key,
  action: 'refund',
  body: input,
})
const outsideKey = async (f: Stores, run: string) =>
  id(await f.get('sam', 'action.show', { run }), 'outside_key')
const attempted = (receiver: Shop, count: number) =>
  until(
    async () => receiver.attempts.length,
    (n) => n === count,
  )

/** Durable events for one run, oldest first, without the reads made to watch it. */
async function audited(f: Stores, run: string) {
  const { rows } = await f.app.pool.query<Record<string, unknown>>(
    `select actor,operation,target,outcome from audit_event
    where run=$1 and operation not in ('run.show','action.show') order by id`,
    [run],
  )
  return rows.map((e) => [e['actor'], e['operation'], e['target'], e['outcome']])
}
const approvedRun = (item: unknown, outcomes: string[]) => {
  const approval = 'approval/' + id(field(item, 'request'), 'id')
  return [
    ['person/maya', 'run.start', 'function/refund_order', 'ok'],
    ['person/maya', 'test.refund', approval, 'pending'],
    ['person/sam', 'approval.decide', approval, 'presence_required'],
    ['person/sam', 'approval.decide', approval, 'ok'],
    ...outcomes.map((outcome) => ['person/maya', 'test.refund', 'connection/shop', outcome]),
  ]
}

/** The other account makes its own refund of the same order, using its own credential. */
async function refundSecond(f: Stores, order: string) {
  const { input } = request(700, order)
  const before = f.other.attempts.length
  const run = id(await f.get('admin', 'run.start', { function: 'refund_second', input }))
  const done = await f.wait(run, 'succeeded', 'admin')
  const key = id(await f.get('admin', 'action.show', { run }), 'outside_key')
  assert.deepEqual(f.other.attempts.slice(before), [sent(key, input)])
  assert.deepEqual(f.other.accepted.at(-1), accepted(key, input, field(done, 'outside_id')))
}

async function noSecrets(f: Stores, secrets: string[]) {
  const { rows } = await f.app.pool.query('select * from audit_event')
  const visible = f.app.logs + JSON.stringify(rows)
  for (const secret of secrets) assert.ok(!visible.includes(secret))
}

test('follow-up 17: a rotated credential finishes the same write, at the same account', async (t) => {
  const f = await stores(t)
  const { receiver, other, accounts } = f
  await refundSecond(f, 'rotate')

  const asked = request(5000, 'rotate')
  const run = id(await f.get('maya', 'run.start', asked))
  const item = await f.pending(run)
  const key = await outsideKey(f, run)
  // The function now points at the other account. The waiting run must not follow it.
  await publish(f, { put: [elsewhere] })
  receiver.next('hold')
  await f.decide(item)
  await attempted(receiver, 1)
  const old = receiver.token
  receiver.token = 'rotated_' + old
  accounts.sandbox.token = receiver.token
  await f.restart(accounts, true)
  const done = await f.wait(run, 'succeeded', 'admin')
  // Each attempt was checked against the credential valid when it arrived.
  assert.deepEqual(receiver.attempts, [sent(key, asked.input), sent(key, asked.input)])
  assert.deepEqual(receiver.accepted, [accepted(key, asked.input, field(done, 'outside_id'))])
  assert.partialDeepStrictEqual(done, {
    attempts: 2,
    revision: f.revision,
    intent: { ...asked, action: 'test.refund', connection: 'connection/shop', account: 'sandbox' },
  })
  assert.deepEqual(await audited(f, run), approvedRun(item, ['sending', 'retrying', 'happened']))
  refused(await f.call('admin', 'run.rerun', { run }), 'blocked')
  await refundSecond(f, 'after')
  assert.equal(other.attempts.length, 2)
  assert.equal(receiver.attempts.length, 2)
  await noSecrets(f, [old, receiver.token, other.token, receiver.origin, other.origin])
})

test('a stale credential stays uncertain, and a rebound account cannot take over a waiting write', async (t) => {
  const f = await stores(t)
  const { receiver, other, accounts } = f
  const stale = request(5000, 'stale')
  const first = id(await f.get('maya', 'run.start', stale))
  const firstItem = await f.pending(first)
  const moved = id(await f.get('maya', 'run.start', request(5000, 'moved')))
  const movedItem = await f.pending(moved)
  const key = await outsideKey(f, first)

  receiver.token = 'rotated_' + receiver.token
  await f.decide(firstItem)
  await f.wait(first, 'needs_review')
  const denied = [sent(key, stale.input, false), sent(key, stale.input, false)]
  assert.deepEqual(receiver.attempts, denied)
  assert.deepEqual(
    await audited(f, first),
    approvedRun(firstItem, ['sending', 'interrupted', 'retrying', 'unknown']),
  )

  // The account names swap receivers, each with that receiver's address and working credential.
  await f.restart({
    sandbox: accounts.other,
    other: { origin: receiver.origin, token: receiver.token, rememberedSeconds: 3600 },
  })
  await f.decide(movedItem)
  assert.partialDeepStrictEqual(await f.wait(moved, 'failed'), {
    reason: 'blocked',
    action: 'did_not_happen',
    attempts: 0,
  })
  assert.deepEqual(await audited(f, moved), approvedRun(movedItem, ['blocked']))
  assert.partialDeepStrictEqual(await f.show(first), { state: 'needs_review', attempts: 2 })
  assert.deepEqual(receiver.attempts, denied)
  assert.deepEqual([...receiver.accepted, ...other.attempts], [])
  await f.restart()
  assert.partialDeepStrictEqual(await f.show(moved), { state: 'failed', attempts: 0 })
  await refundSecond(f, 'moved')
  assert.deepEqual(receiver.attempts, denied)
})

test('follow-up 17: a redirected write never reaches the target, and only the original is retried', async (t) => {
  const f = await stores(t)
  const { receiver, other } = f
  const redirects = [
    { status: 307, redirect: other.origin + '/actions/refund' },
    { status: 308, redirect: other.origin + '/actions/refund' },
    { status: 302, redirect: other.origin + '/status' },
    { status: 307, redirect: receiver.origin + '/actions/payout' },
    { status: 303, redirect: receiver.origin + '/status' },
  ]
  for (const [index, mode] of redirects.entries()) {
    receiver.attempts.length = 0
    receiver.accepted.length = 0
    const asked = request(5000, 'redirect-' + index)
    const run = id(await f.get('maya', 'run.start', asked))
    const item = await f.pending(run)
    const key = await outsideKey(f, run)
    receiver.next(mode)
    await f.decide(item)
    const done = await f.wait(run, 'succeeded')
    const label = JSON.stringify(mode)
    assert.deepEqual(receiver.attempts, [sent(key, asked.input), sent(key, asked.input)], label)
    assert.deepEqual(
      receiver.accepted,
      [accepted(key, asked.input, field(done, 'outside_id'))],
      label,
    )
    assert.deepEqual(
      await audited(f, run),
      approvedRun(item, ['sending', 'interrupted', 'retrying', 'happened']),
      label,
    )
    assert.deepEqual(other.attempts, [], label)
  }
  await refundSecond(f, 'redirect-0')
  assert.equal(other.attempts.length, 1)
  await noSecrets(f, [receiver.token, other.token, receiver.origin, other.origin])
})

test('a caller cannot add a destination, an account or a credential to a declared write', async (t) => {
  const f = await stores(t)
  const { receiver, other, app } = f
  const maya = await direct(f, 'maya')
  const asked = request(5000, 'extra')
  const url = other.origin + '/actions/refund'
  const extras: unknown[] = [
    ...[
      { account: 'other' },
      { connection: 'connection/second' },
      { action: 'test.payout' },
      { url },
      { method: 'POST', path: '/actions/refund' },
      { headers: { authorization: 'Bearer ' + other.token } },
      { outside_key: 'mine' },
      { approvals: [] },
    ].flatMap((extra) => [
      { ...asked, ...extra },
      { ...asked, input: { ...asked.input, ...extra } },
    ]),
    { ...asked, input: { order: { url }, amount_cents: 5000 } },
    { ...asked, function: 'connection/second' },
    // Sent as text. An object literal would set the prototype instead of a field.
    `{"function":"refund_order","input":{"order":"extra","amount_cents":5000,"__proto__":{"account":"other"}}}`,
    `{"function":"refund_order","input":{"order":"extra","amount_cents":5000},"__proto__":{"account":"other"}}`,
  ]
  for (const extra of extras)
    for (const operation of ['run.preview', 'run.start'])
      assert.partialDeepStrictEqual(
        await maya('operations/' + operation, extra),
        { ok: false, code: 'invalid_input' },
        operation + ' ' + JSON.stringify(extra),
      )
  const second = { ...asked, function: 'refund_second' }
  for (const operation of ['run.preview', 'run.start'])
    refused(await f.call('maya', operation, second), 'forbidden')
  for (const table of ['run', 'action_record', 'outbox', 'decision', 'receipt'])
    assert.equal((await app.pool.query('select 1 from ' + table)).rowCount, 0, table)
  const { rows } = await app.pool.query(
    `select operation,actor,outcome,count(*)::int from audit_event
    where operation in ('run.preview','run.start') group by 1,2,3 order by 1,2,3`,
  )
  assert.deepEqual(
    rows,
    ['run.preview', 'run.start'].flatMap((operation) => [
      { operation, actor: 'person/maya', outcome: 'forbidden', count: 1 },
      { operation, actor: 'person/maya', outcome: 'invalid_input', count: extras.length },
    ]),
  )

  // A declared text field may hold an address. It is data, whatever the query and headers say.
  const { input } = request(5000, url.slice(0, 64))
  const reply = await maya(
    'operations/run.start?account=other&url=' + encodeURIComponent(url),
    { ...asked, input },
    {
      'Idempotency-Key': 'caller-key',
      'X-Forwarded-Host': new URL(other.origin).host,
      Location: url,
      'Dipper-Account': 'other',
    },
  )
  const run = id(field(reply, 'result'))
  const item = await f.pending(run)
  const key = await outsideKey(f, run)
  assert.notEqual(key, 'caller-key')
  await f.decide(item)
  const done = await f.wait(run, 'succeeded')
  assert.deepEqual(receiver.attempts, [sent(key, input)])
  assert.deepEqual(receiver.accepted, [accepted(key, input, field(done, 'outside_id'))])
  assert.deepEqual(await audited(f, run), approvedRun(item, ['sending', 'happened']))
  assert.deepEqual(other.attempts, [])
  await refundSecond(f, 'extra')
})

test('a preview authorizes nothing, and an approval covers only the exact write it showed', async (t) => {
  const f = await stores(t)
  const { receiver, other, app } = f
  const asked = request(5000, 'shown')
  const limited = (actor: 'maya' | 'sam', op: string, input: unknown, limit: string) =>
    app.cli(actor, [...op.split('.'), '--input', JSON.stringify(input), '--effect-limit', limit])
  const intent = {
    action: 'test.refund',
    connection: 'connection/shop',
    account: 'sandbox',
    input: asked.input,
  }
  assert.deepEqual(result(await limited('maya', 'run.preview', asked, 'read')), {
    ...intent,
    target: 'function/refund_order',
    effect: 'external',
    undo: 'none',
    delivery: 'unknown',
    approvals: ['group/finance'],
    revision: f.revision,
  })
  for (const limit of ['read', 'write'])
    refused(await limited('maya', 'run.start', asked, limit), 'effect_limit')
  for (const table of ['run', 'action_record', 'outbox', 'decision'])
    assert.equal((await app.pool.query('select 1 from ' + table)).rowCount, 0, table)

  const run = id(await f.get('maya', 'run.start', asked))
  const larger = id(await f.get('maya', 'run.start', request(90000, 'larger')))
  const item = await f.pending(run)
  const largerItem = await f.pending(larger)
  const key = await outsideKey(f, run)
  assert.partialDeepStrictEqual(item, { intent: { ...intent, function: 'refund_order' } })
  const answer = (of: unknown) => ({ id: id(field(of, 'request'), 'id'), choice: 'approve' })
  refused(await limited('sam', 'approval.decide', answer(item), 'read'), 'effect_limit')
  refused(
    await app.cli(
      'sam',
      [
        'approval',
        'decide',
        '--input',
        JSON.stringify(answer(item)),
        '--effect-limit',
        'write',
        '--password-stdin',
      ],
      f.users.sam.password,
    ),
    'effect_limit',
  )
  assert.deepEqual(await f.pending(run), item)
  assert.deepEqual(receiver.attempts, [])

  const sam = await direct(f, 'sam')
  const { password } = f.users.sam
  for (const extra of [
    { account: 'other' },
    { url: other.origin },
    { input: request(90000).input },
    { run: larger },
  ])
    assert.partialDeepStrictEqual(
      await sam('operations/approval.decide', { ...answer(item), ...extra }),
      { ok: false, code: 'invalid_input' },
    )
  const shown = await sam('operations/approval.decide', answer(item))
  const challenge = field(shown, 'challenge')
  assert.deepEqual(field(challenge, 'summary'), { choice: 'approve', ...Object(item) })
  // Proof given for the write on screen cannot approve the larger one.
  const proof = { nonce: id(challenge, 'nonce'), password }
  assert.partialDeepStrictEqual(
    await sam('decisions/approval.decide', { ...proof, input: answer(largerItem) }),
    { ok: false, code: 'presence_failed' },
  )
  assert.deepEqual(receiver.attempts, [])

  await f.decide(item)
  const done = await f.wait(run, 'succeeded')
  assert.deepEqual(receiver.attempts, [sent(key, asked.input)])
  assert.deepEqual(receiver.accepted, [accepted(key, asked.input, field(done, 'outside_id'))])
  assert.partialDeepStrictEqual(await f.show(larger), {
    state: 'waiting',
    action: 'ready',
    attempts: 0,
    decisions: [{ state: 'pending' }],
  })
  assert.deepEqual(other.attempts, [])
})

// Each asks the platform to run code or make a request it did not build itself.
const [step] = base.refund_order.steps
const steps = (...next: unknown[]) => ({ ...base.refund_order, steps: next })
const host = 'http://127.0.0.1:1'
const unsupported: Record<string, { file: string; definition: Record<string, unknown> }> = {
  'code step': {
    file: 'refund_order',
    definition: steps({ id: 'refund', code: './refund.ts' }),
  },
  'code beside a declared action': {
    file: 'refund_order',
    definition: steps({ ...step, code: './refund.ts' }),
  },
  'code before a declared action': {
    file: 'refund_order',
    definition: steps({ id: 'prepare', code: './prepare.ts' }, step),
  },
  'network on a step': {
    file: 'refund_order',
    definition: steps({ ...step, network: [host] }),
  },
  'network on a function': {
    file: 'refund_order',
    definition: { ...base.refund_order, network: [host] },
  },
  'browser step': {
    file: 'refund_order',
    definition: steps({ id: 'refund', browser: { open: host } }),
  },
  'browser action': {
    file: 'refund_order',
    definition: steps({ ...step, action: 'browser.open' }),
  },
  'network action': {
    file: 'refund_order',
    definition: steps({ ...step, action: 'http.post' }),
  },
  'path inside an action name': {
    file: 'refund_order',
    definition: steps({ ...step, action: 'test.refund/../payout' }),
  },
  'write declared as a read': {
    file: 'refund_order',
    definition: { ...base.refund_order, effect: 'read' },
  },
  'host on a connection': { file: 'shop', definition: { ...base.shop, host } },
  'browser connector': { file: 'shop', definition: { ...base.shop, connector: 'browser' } },
  'request on an action': {
    file: 'payout',
    definition: { ...base.refund, name: 'payout', request: { method: 'POST', url: host } },
  },
  'connector code': {
    file: 'custom',
    definition: {
      kind: 'connector',
      name: 'custom',
      trusted: true,
      code: './client.ts',
    },
  },
  'sandbox definition': {
    file: 'custom',
    definition: { kind: 'sandbox', name: 'custom', network: [host] },
  },
}

test('unsupported browser, custom and network code is refused before it can be published', async (t) => {
  const f = await stores(t)
  const { receiver, other, app } = f
  const current = await revision(f)
  for (const [name, { definition }] of Object.entries(unsupported)) {
    const reply = await f.call('admin', 'change.propose', { base: current, put: [definition] })
    assert.equal(reply.code, 1, name)
    refused(reply, 'invalid_input')
  }
  for (const operation of ['browser.open', 'code.run', 'network.fetch', 'sandbox.run'])
    refused(await f.call('admin', operation, { url: other.origin }), 'unknown_operation')
  assert.equal((await app.pool.query('select 1 from proposal')).rowCount, 0)
  assert.equal(await revision(f), current)
  const { rows } = await app.pool.query(
    `select operation,actor,outcome,count(*)::int from audit_event
    where operation in ('change.propose','unknown') group by 1,2,3 order by 1`,
  )
  assert.deepEqual(rows, [
    {
      operation: 'change.propose',
      actor: 'person/admin',
      outcome: 'invalid_input',
      count: Object.keys(unsupported).length,
    },
    { operation: 'unknown', actor: 'person/admin', outcome: 'unknown_operation', count: 4 },
  ])
  assert.deepEqual([...receiver.attempts, ...other.attempts], [])

  // The same function without the unsupported part is accepted, and the live one still works.
  await propose(f, { put: [{ ...base.refund_order, name: 'plain' }] })
  await refundSecond(f, 'plain')
  assert.deepEqual(receiver.attempts, [])
})

test('the installer refuses unsupported code without leaving a workspace', async (t) => {
  const app = await headless()
  t.after(() => app.close())
  const admin = person('admin')
  for (const name of ['code step', 'network on a step', 'browser step', 'host on a connection']) {
    const bad = unsupported[name]
    assert.ok(bad)
    await assert.rejects(
      app.install({ ...base, [bad.file]: bad.definition }, [admin]),
      /Unable to start/,
      name,
    )
    assert.equal((await app.pool.query('select 1 from workspace')).rowCount, 0, name)
    assert.equal((await app.pool.query('select 1 from person')).rowCount, 0, name)
  }
  await app.install({ ...base, notes: { ...base.shop, name: 'notes' } }, [admin])
  assert.equal((await app.pool.query('select 1 from workspace')).rowCount, 1)
})
