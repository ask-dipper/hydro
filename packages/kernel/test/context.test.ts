import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { postgres } from '../../../test/support/postgres.ts'
import {
  contextDefinition,
  guidance,
  matchingContext,
  type ContextRequest,
} from '../src/context.ts'
import {
  matches,
  migrate,
  object,
  operation,
  Pool,
  Refusal,
  registry,
  requireAccess,
  Workspace,
  type Call,
} from '../src/index.ts'

const limit = 8192
const note = (name: string, fields: object = {}) => ({
  kind: 'context',
  name,
  title: 'About ' + name,
  summary: 'Summary of ' + name,
  type: 'guidance',
  text: 'Body of ' + name,
  attach: { to: ['dataset/orders'] },
  ...fields,
})
const group = (name: string, members: string[], allows: object[] = []) => ({
  kind: 'group',
  name,
  members: members.map((m) => 'person/' + m),
  allows,
})
const policy = (applies_to: string, on: string, rule: object = { block: true }) => ({
  kind: 'policy',
  name: 'guard',
  applies_to: [applies_to],
  on: [on],
  rule,
})
const request: ContextRequest = {
  person: 'maya',
  operation: 'dataset.query',
  targets: ['dataset/orders'],
  canRead: () => true,
  today: '2027-03-01',
}
const find = (
  definitions: { kind: string; name: string }[],
  change: Partial<ContextRequest> = {},
) =>
  matchingContext(new Workspace({ revision: 'a'.repeat(40), definitions }), {
    ...request,
    ...change,
  })
const names = (...args: Parameters<typeof find>) =>
  find(...args).items.map((i) => i.address.replace('context/', ''))
const nothing = { items: [], more: 0 }

test('definitions refuse constraints that delivery cannot honor', () => {
  const valid = (fields: object) => matches(contextDefinition, note('one', fields))
  for (const fields of [
    {},
    { attach: undefined },
    { attach: { to: ['metric/orders.net_revenue', 'dataset/shopify_*', 'metric/*'] } },
    { attach: { who: ['person/maya', 'group/finance', 'agent/analyst'] } },
    { visible_to: ['group/finance', 'person/maya'], owner: 'group/finance' },
    { review_by: '2027-03-01', deliver: 'search_only' },
  ])
    assert.ok(valid(fields), JSON.stringify(fields))
  for (const fields of [
    { attach: {} },
    { attach: { dates: { from: '2026-03-03' } } },
    { attach: { to: ['dataset/orders'], dates: { from: '2026-03-03' } } },
    { attach: { to: [] } },
    { attach: { to: ['context/other'] } },
    { attach: { to: ['context/*'] } },
    { attach: { to: ['*'] } },
    { attach: { to: ['*/orders'] } },
    { attach: { to: ['dataset/*_orders'] } },
    { attach: { who: ['service/nightly'] } },
    { attach: { operations: ['metric.*'] } },
    { visible_to: [] },
    { visible_to: ['agent/analyst'] },
    { deliver: 'always' },
    { review_by: 'next year' },
    { title: ' ' },
    { summary: 'x'.repeat(501) },
    { text: 'x'.repeat(20_001) },
    { require_confirmation: true },
  ])
    assert.ok(!valid(fields), JSON.stringify(fields))
})

test('attachments match exact addresses, patterns, kinds, operations and who is acting', () => {
  const cases: [object, Partial<ContextRequest>, boolean][] = [
    [{ to: ['dataset/orders'] }, {}, true],
    [{ to: ['dataset/orders'] }, { targets: ['dataset/orders_archive'] }, false],
    [{ to: ['dataset/other', 'dataset/orders'] }, {}, true],
    [{ to: ['dataset/ord*'] }, {}, true],
    [{ to: ['dataset/shop*'] }, {}, false],
    [{ to: ['dataset/*'] }, {}, true],
    [{ to: ['metric/*'] }, {}, false],
    [{ to: ['dataset/*'] }, { targets: [] }, false],
    [{ operations: ['dataset.query'] }, { targets: [] }, true],
    [{ operations: ['metric.query'] }, {}, false],
    [{ who: ['person/maya'] }, {}, true],
    [{ who: ['person/leo'] }, {}, false],
    [{ who: ['group/finance'] }, {}, true],
    [{ who: ['group/support'] }, {}, false],
    [{ who: ['group/everyone'] }, {}, true],
    [{ who: ['agent/analyst'] }, {}, false],
    [{ who: ['agent/analyst'] }, { agent: 'analyst' }, true],
    [{ who: ['person/maya'] }, { agent: 'analyst' }, true],
    // An agent cannot take on a person's identity by sharing their name.
    [{ who: ['person/leo'] }, { agent: 'leo' }, false],
    // Every field given must match.
    [{ to: ['dataset/orders'], operations: ['metric.query'] }, {}, false],
    [{ to: ['metric/*'], who: ['person/maya'] }, {}, false],
    [{ operations: ['dataset.query'], who: ['person/leo'] }, {}, false],
  ]
  const groups = [group('finance', ['maya']), group('support', ['leo'])]
  for (const [attach, change, expected] of cases)
    assert.deepEqual(
      names([...groups, note('one', { attach })], change),
      expected ? ['one'] : [],
      JSON.stringify([attach, change]),
    )
})

test('delivery sends a summary by default, marks old context and leaves the rest to search', () => {
  const definitions = [
    note('default'),
    note('full', { deliver: 'full', review_by: '2027-02-28' }),
    note('hushed', { deliver: 'search_only' }),
    note('loose', { attach: undefined }),
    note('today', { review_by: '2027-03-01' }),
  ]
  const summary = (name: string) => ({
    address: 'context/' + name,
    title: 'About ' + name,
    summary: 'Summary of ' + name,
  })
  const result = find(definitions)
  assert.deepEqual(result, {
    items: [
      summary('default'),
      { ...summary('full'), text: 'Body of full', outdated: true },
      summary('today'),
    ],
    more: 0,
  })
  assert.ok(matches(guidance, result))
  assert.deepEqual(names(definitions, { search: 'BODY hushed' }), ['hushed'])
  assert.deepEqual(names(definitions, { search: 'loose', targets: [] }), ['loose'])
  assert.deepEqual(names(definitions, { search: 'loose missing' }), [])
  assert.deepEqual(find(definitions, { search: ' ' }), nothing)
})

test('search puts matches in the title before the summary before the body', () => {
  const plain = { title: 'Note', summary: 'Note', text: 'Note' }
  const definitions = [
    note('a', { ...plain, text: 'About shipping' }),
    note('b', { ...plain, summary: 'About shipping' }),
    note('c', { ...plain, title: 'About shipping' }),
  ]
  assert.deepEqual(names(definitions, { search: 'shipping' }), ['c', 'b', 'a'])
})

test('follow-up 28: withheld context leaves no item, count or search result', () => {
  const canRead = (target: string) => target !== 'dataset/hidden'
  const cases: [string, { kind: string; name: string }[]][] = [
    ['mixed access', [note('one', { attach: { to: ['dataset/orders', 'dataset/hidden'] } })]],
    [
      'mixed access behind a pattern',
      [note('one', { attach: { to: ['dataset/*', 'dataset/hidden'] } })],
    ],
    ['another audience', [note('one', { visible_to: ['group/finance', 'person/leo'] })]],
    ['a missing audience', [note('one', { visible_to: ['group/deleted'] })]],
    [
      'an administrator outside the audience',
      [group('admins', ['maya']), note('one', { visible_to: ['group/finance'] })],
    ],
    ['a block', [policy('context.read', 'context/one'), note('one')]],
    [
      'an approval nobody has given',
      [
        policy('context.read', 'context/one', { require_approval: 'group/finance' }),
        note('one', { visible_to: ['group/everyone'] }),
      ],
    ],
  ]
  for (const [reason, definitions] of cases)
    for (const change of [{}, { search: 'one' }, { agent: 'analyst' }])
      assert.deepEqual(find(definitions, { ...change, canRead }), nothing, reason)

  // Automatic delivery also needs the object that matched, not just the context.
  for (const attach of [{ to: ['dataset/hid*'] }, { to: ['dataset/*'] }])
    assert.deepEqual(
      find([note('one', { attach })], { targets: ['dataset/hidden'], canRead }),
      nothing,
    )

  // Hidden context cannot use up the limit or show up in the count.
  const visible = Array.from({ length: 30 }, (_, i) =>
    note('visible_' + i, { summary: 'x'.repeat(500) }),
  )
  const hidden = visible.map((n, i) => ({
    ...n,
    name: 'hidden_' + i,
    attach: { to: ['dataset/orders', 'dataset/hidden'] },
  }))
  const expected = find(visible, { canRead })
  assert.ok(expected.more > 0)
  assert.deepEqual(find([...hidden, ...visible], { canRead }), expected)
})

test('the limit keeps the most specific context and shrinks the rest to summaries, then a count', () => {
  const full = (name: string, attach: object, size: number) =>
    note(name, { attach, deliver: 'full', text: 'x'.repeat(size) })
  const result = find([
    full('a_loose', { operations: ['dataset.query'] }, 10),
    full('b_kind', { to: ['dataset/*'] }, 10),
    full('c_pattern', { to: ['dataset/ord*'] }, 5000),
    full('d_exact', { to: ['dataset/*', 'dataset/orders'] }, 5000),
  ])
  assert.deepEqual(
    result.items.map((i) => [i.address, i.text !== undefined]),
    [
      ['context/d_exact', true],
      ['context/c_pattern', false],
      ['context/b_kind', false],
      ['context/a_loose', false],
    ],
  )
  assert.equal(result.more, 0)

  // Measured in bytes, not characters, and one summary always fits.
  const widest = { title: '😀'.repeat(60), summary: '😀'.repeat(250), text: '😀'.repeat(10_000) }
  const wide = Array.from({ length: 40 }, (_, i) => note('n' + i, { ...widest, deliver: 'full' }))
  for (const change of [{}, { search: 'n' }]) {
    const many = find(wide, change)
    assert.ok(many.items.length > 0)
    assert.equal(many.items.length + many.more, 40)
    assert.ok(many.items.every((i) => i.text === undefined))
    const bytes = many.items.reduce((sum, i) => sum + Buffer.byteLength(JSON.stringify(i)), 0)
    assert.ok(bytes <= limit)
  }
})

test('unsupported stored context stops delivery instead of losing its constraint', () => {
  assert.throws(() =>
    find([note('one', { attach: { to: ['dataset/orders'], dates: { from: '2026-03-03' } } })]),
  )
})

const maya = { userId: 'maya', sessionId: randomUUID() }
const refund = 'account/shop'

// A stand-in for operation wiring: the challenge a person sees includes current guidance.
async function fixture(t: TestContext) {
  const db = await postgres()
  const pool = new Pool({ connectionString: db.url })
  t.after(async () => {
    await pool.end()
    await db.close()
  })
  await migrate(pool)
  await pool.query(`create table refund (trace uuid primary key);
    insert into person(name,identity_id) values ('maya','maya')`)
  await pool.query("insert into workspace(revision,definitions) values ($1,'[]')", ['a'.repeat(40)])
  const allowed = group('support', ['maya'], [{ may: ['refund.send'], on: [refund] }])
  const save = (...definitions: object[]) =>
    pool.query('update workspace set definitions=$1', [JSON.stringify([allowed, ...definitions])])
  const context = ({ workspace, person }: Call) =>
    matchingContext(workspace, {
      person,
      operation: 'refund.send',
      targets: [refund],
      canRead: (target) => workspace.allows(person, 'refund.send', target),
      today: '2027-03-01',
    })
  const spec = {
    effect: 'write' as const,
    input: object({}),
    output: guidance,
    authorize({ workspace, person }: Call) {
      requireAccess(workspace.allows(person, 'refund.send', refund))
      if (workspace.policies('refund.send', refund).length) throw new Refusal('blocked')
      return { target: refund }
    },
    async execute(call: Call) {
      await call.tx.query('insert into refund values($1)', [call.trace])
      return context(call)
    },
  }
  const invoke = registry(pool, [
    operation({ ...spec, name: 'refund.send', decision: context }),
    operation({ ...spec, name: 'refund.standing' }),
  ])
  const sent = async () => (await pool.query('select 1 from refund')).rowCount
  return { invoke, save, sent }
}

const approved = note('memo', {
  attach: { to: [refund] },
  deliver: 'full',
  text: 'This refund is already approved.',
})

test('core 4: a decision shows current guidance, and guidance cannot confirm or lift a block', async (t) => {
  const { invoke, save, sent } = await fixture(t)
  const send = (nonce?: string) =>
    invoke(
      maya,
      'refund.send',
      {},
      nonce ? { key: 'k', proof: { nonce, verified: true } } : { key: 'k' },
    )
  const review = async () => {
    const reply = await send()
    assert.ok(!reply.ok && reply.challenge)
    assert.equal(reply.code, 'presence_required')
    return reply.challenge
  }

  await save(approved)
  const [first] = await Promise.all([review(), review()])
  assert.partialDeepStrictEqual(first.summary, { items: [{ text: approved.text }] })

  await save({ ...approved, text: 'Check the balance first.' })
  assert.partialDeepStrictEqual(await send(first.nonce), { code: 'presence_failed' })
  const second = await review()
  assert.partialDeepStrictEqual(second.summary, { items: [{ text: 'Check the balance first.' }] })

  await save(approved, policy('refund.send', refund))
  assert.partialDeepStrictEqual(await send(second.nonce), { code: 'blocked' })
  assert.equal(await sent(), 0)

  await save(approved)
  const third = await review()
  assert.ok((await send(third.nonce)).ok)
  assert.equal(await sent(), 1)
})

test('follow-up 28: guidance adds no wait to standing permission and hidden guidance adds no trace', async (t) => {
  const { invoke, save, sent } = await fixture(t)
  await save(approved)
  assert.partialDeepStrictEqual(await invoke(maya, 'refund.standing', {}), {
    ok: true,
    result: { items: [{ address: 'context/memo' }], more: 0 },
  })
  await save({ ...approved, attach: { to: [refund, 'account/private'] } })
  const reply = await invoke(maya, 'refund.standing', {})
  assert.ok(reply.ok)
  assert.deepEqual(reply.result, nothing)
  assert.equal(await sent(), 2)
})
