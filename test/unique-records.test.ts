import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dated } from '../packages/work/test/editable-fixture.ts'
import { propose, publish, sign } from './support/changes.ts'
import { direct, field, fixture, id } from './support/flow.ts'
import { refused, result } from './support/headless.ts'
import { dataset, notebook, recordOps } from './support/records.ts'

type Changes = Record<string, string | number>
const unique_when = { columns: ['area', 'due'], where: { state: 'ready' } }
const ruled = () => ({ ...dated(), unique_when })
const slot = { area: 'east', due: '2026-03-08' }
const ready = { state: 'ready' }

async function rooms(notes: Record<string, unknown> = ruled()) {
  const book = notebook()
  // Everything a decision needs elsewhere, but no search.
  const reviewers = {
    kind: 'group',
    name: 'reviewers',
    members: ['person/leo'],
    allows: [
      {
        may: ['record.decide', ...recordOps.filter((op) => op !== 'record.search')],
        on: ['dataset/notes'],
      },
    ],
  }
  const f = await fixture(true, { ...book, notes, reviewers })
  let revision = f.revision
  const create = async (changes: Changes = {}) => {
    const fields = { title: 'Private draft', score: 10, ...slot, ...changes }
    return id(await f.get('maya', 'record.create', { dataset, revision, fields }), 'record')
  }
  const current = async (record: string) =>
    field(await f.get('maya', 'record.get', { dataset, record }), 'current')
  const decision = (record: string, base: number, fields: Changes = ready) => ({
    dataset,
    revision,
    record,
    base,
    fields,
  })
  const edit = (record: string, base: number, fields: Changes) =>
    f.get('maya', 'record.update', { dataset, revision, edits: [{ record, base, fields }] })
  const holders = async (match: Changes = slot) => {
    const found = field(
      await f.get('sam', 'record.search', { dataset, match: { ...match, ...ready } }),
      'records',
    )
    assert.ok(Array.isArray(found))
    return found.map((record) => id(record, 'record'))
  }
  const release = async (patch: Parameters<typeof publish>[1]) => {
    revision = await publish(f, patch)
  }
  return { ...f, create, current, decision, edit, holders, release }
}

test('competing decisions leave one marked record, and only a cleared mark frees its place', async (t) => {
  const f = await rooms()
  t.after(f.close)
  // Unmarked records may share values.
  const pair = [await f.create(), await f.create()] as const
  const replies = await Promise.all([
    sign(f, 'maya', 'record.decide', f.decision(pair[0], 1), 'maya'),
    sign(f, 'sam', 'record.decide', f.decision(pair[1], 1), 'sam'),
  ])
  assert.deepEqual(replies.map((r) => r.code).sort(), [0, 1])
  const won = replies[0].code === 0 ? 0 : 1
  const [winner, loser] = won === 0 ? pair : [pair[1], pair[0]]
  const actor = won === 0 ? 'maya' : 'sam'
  const lost = replies[1 - won]
  assert.ok(lost)
  refused(lost, 'not_unique')
  assert.deepEqual(await f.holders(), [winner])
  assert.partialDeepStrictEqual(await f.current(loser), { version: 1, values: { state: 'open' } })

  await f.restart()
  const denied = await sign(f, 'sam', 'record.decide', f.decision(loser, 1))
  refused(denied, 'not_unique')
  // Refused before the review, with nothing from either record.
  assert.doesNotMatch(denied.stderr, /Private draft|2026-03-08|east/)
  assert.ok(!denied.stderr.includes(winner))
  // The holder can be decided again, including without a change.
  const again = f.decision(winner, 2, { ...ready, score: 11 })
  assert.partialDeepStrictEqual(result(await sign(f, 'sam', 'record.decide', again)), {
    version: 3,
  })
  const same = result(await sign(f, 'sam', 'record.decide', f.decision(winner, 3)))
  assert.partialDeepStrictEqual(same, { version: 3 })

  // Moving a marked record keeps its mark, so its destination must be free.
  const moved = await f.create({ due: '2026-03-09' })
  result(await sign(f, 'sam', 'record.decide', f.decision(moved, 1)))
  const onto = f.decision(moved, 2, { ...slot, ...ready })
  refused(await sign(f, 'sam', 'record.decide', onto), 'not_unique')
  assert.partialDeepStrictEqual(await f.current(moved), {
    version: 2,
    values: { due: '2026-03-09', state: 'ready' },
  })
  const away = f.decision(moved, 2, { area: 'west', ...ready })
  result(await sign(f, 'sam', 'record.decide', away))
  const vacated = await f.create({ due: '2026-03-09' })
  result(await sign(f, 'sam', 'record.decide', f.decision(vacated, 1)))

  // An ordinary edit resets the mark, even on a column outside the rule.
  assert.partialDeepStrictEqual(await f.edit(winner, 3, { score: 12 }), {
    saved: [{ version: 4, reset: ['state'] }],
  })
  assert.deepEqual(await f.holders(), [])
  result(await sign(f, 'sam', 'record.decide', f.decision(loser, 1)))
  assert.deepEqual(await f.holders(), [loser])
  refused(await sign(f, 'sam', 'record.decide', f.decision(winner, 4)), 'not_unique')
  // A repeat reports the save that happened. It does not mark the record again.
  const repeat = await sign(f, actor, 'record.decide', f.decision(winner, 1), actor)
  assert.partialDeepStrictEqual(result(repeat), { record: winner, version: 2 })
  assert.deepEqual(await f.holders(), [loser])
})

test('a review opened before a competing save is checked again when it is signed', async (t) => {
  const f = await rooms()
  t.after(f.close)
  const sessions = [
    { api: await direct(f, 'maya'), password: f.users.maya.password },
    { api: await direct(f, 'sam'), password: f.users.sam.password },
  ]
  for (const due of ['2026-04-01', '2026-04-02', '2026-04-03', '2026-04-04']) {
    const held = await Promise.all(
      sessions.map(async ({ api, password }) => {
        const input = f.decision(await f.create({ due }), 1)
        const challenge = field(await api('operations/record.decide', input), 'challenge')
        const body = { nonce: id(challenge, 'nonce'), password, input }
        return () => api('decisions/record.decide', body)
      }),
    )
    const replies = await Promise.all(held.map((answer) => answer()))
    assert.deepEqual(replies.map((r) => field(r, 'ok')).sort(), [false, true])
    assert.partialDeepStrictEqual(
      replies.find((r) => field(r, 'ok') === false),
      { code: 'not_unique' },
    )
    assert.equal((await f.holders({ area: 'east', due })).length, 1)
  }
})

test('the first save pins the rule, and deciding under it needs an unrestricted search', async (t) => {
  const f = await rooms()
  t.after(f.close)
  await Promise.all([f.login('admin'), f.login('leo')])
  const old = await propose(f, { put: [dated()] })
  const record = await f.create()
  refused(await sign(f, 'admin', 'change.publish', { change: old }), 'blocked')
  const base = f.revision
  for (const notes of [
    dated(),
    { ...ruled(), unique_when: { ...unique_when, columns: ['area'] } },
    { ...ruled(), unique_when: { ...unique_when, where: { state: 'closed' } } },
  ])
    refused(await f.call('admin', 'change.propose', { base, put: [notes] }), 'blocked')
  // Text and other unrelated properties are not part of the pin.
  await f.release({ put: [{ ...ruled(), description: 'Rooms by day.' }] })
  refused(await sign(f, 'leo', 'record.decide', f.decision(record, 1)), 'forbidden')
  const policy = {
    kind: 'policy',
    name: 'no_search',
    applies_to: ['record.search'],
    on: ['dataset/notes'],
    rule: { block: true },
  }
  await f.release({ put: [policy] })
  refused(await sign(f, 'sam', 'record.decide', f.decision(record, 1)), 'blocked')
  assert.partialDeepStrictEqual(await f.current(record), { version: 1 })
})

test('a dataset saved before the rule existed keeps working and can never gain one', async (t) => {
  const f = await rooms(dated())
  t.after(f.close)
  await Promise.all([f.login('admin'), f.login('leo')])
  const pair = [await f.create(), await f.create()] as const
  // The table as an earlier release left it. Starting again migrates it.
  await f.app.pool.query('alter table record_scope drop column unique_when')
  await f.restart()
  await f.restart()
  const add = { base: f.revision, put: [ruled()] }
  refused(await f.call('admin', 'change.propose', add), 'blocked')
  // No rule: duplicates are allowed, and no new permission is needed.
  for (const record of pair) result(await sign(f, 'leo', 'record.decide', f.decision(record, 1)))
  assert.deepEqual((await f.holders()).sort(), [...pair].sort())
})
