import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  changeRecord,
  newRecord,
  restoreRecord,
  type By,
  type RecordState,
} from '../src/record-edit.ts'
import type { Fields } from '../src/editable.ts'
import { dated, id, note, notes } from './editable-fixture.ts'

const stale = { code: 'stale' }
const edit = (record: RecordState, base: number, fields: Fields, by: By = 'person') =>
  changeRecord(notes(), record, { by, base, fields })
const save = (record: RecordState, fields: Fields, by: By = 'person') =>
  edit(record, record.version, fields, by).record

test('a second save of the same column is refused, even with the same value or after a round trip', () => {
  const second = save(note(), { score: 15, title: 'Two' })
  const third = save(second, { score: 20 })
  const back = save(third, { score: 15 })
  assert.equal(back.values['score'], note().values['score'])
  for (const score of [15, 30]) assert.throws(() => edit(back, 1, { score }), stale)
  assert.throws(() => edit(back, 2, { score: 30, area: 'west' }), stale)
  assert.throws(() => edit(note(), 2, { score: 30 }), stale)
  assert.equal(edit(back, 4, { score: 30 }).record.version, 5)
})

test('restoring an older version changes only ordinary fields and never rewinds conflict detection', () => {
  const old = save(note(), { state: 'ready', check: 'yes', score: 45 })
  const now = save(old, { title: 'Changed', state: 'closed', check: 'yes', score: 30 })
  const before = structuredClone([old, now])
  const restored = restoreRecord(notes(), now, old)
  assert.deepEqual(restored.record, {
    version: 4,
    values: { ...note().values, score: 45 },
    changed: { ...note().changed, title: 4, state: 4, check: 4, score: 4 },
  })
  assert.deepEqual(restored.reset, ['state', 'check'])
  assert.deepEqual([old, now], before)
  assert.throws(() => edit(restored.record, 2, { score: 32 }), stale)
  assert.throws(() => restoreRecord(notes(), old, now), { code: 'invalid_input' })
  assert.throws(() => restoreRecord(notes(), now, now), { code: 'invalid_input' })
  const other = {
    ...old,
    values: { ...old.values, note_id: '6b411774-ea38-446d-942a-bde5d1159356' },
  }
  assert.throws(() => restoreRecord(notes(), now, other), { code: 'invalid_input' })
  assert.throws(() => restoreRecord(notes(), save(old, { state: 'closed' }), old), {
    code: 'unchanged',
  })
  assert.throws(
    () => restoreRecord(notes(), now, { ...old, values: { ...old.values, score: 101 } }),
    /Invalid stored data/,
  )
})

test('ordinary edits to different columns are both kept and reported as merged', () => {
  const current = save(note(), { title: 'Two' })
  const before = structuredClone(current)
  const { record, merged, reset } = edit(current, 1, { score: 20 }, 'agent')
  assert.deepEqual([record.version, merged, reset], [3, true, []])
  assert.deepEqual(record.values, { ...note().values, title: 'Two', score: 20 })
  assert.deepEqual(record.changed, { ...note().changed, title: 2, score: 3 })
  assert.deepEqual(current, before)
  assert.equal(edit(current, 2, { score: 20 }).merged, false)
})

test('a decision never merges with another edit, in either order', () => {
  const ready = save(note(), { state: 'ready' })
  assert.throws(() => edit(ready, 1, { score: 45 }), stale)
  assert.throws(() => edit(ready, 1, { score: 45 }, 'agent'), stale)
  assert.throws(() => edit(save(note(), { score: 45 }), 1, { state: 'ready' }), stale)
  assert.throws(() => edit(save(note(), { score: 45 }), 1, { title: 'Two', state: 'open' }), stale)
  // Marked and unmarked again: the values match what the editor saw, the decisions do not.
  assert.throws(() => edit(save(ready, { state: 'open' }), 1, { score: 45 }), stale)
  assert.throws(() => edit(save(ready, { title: 'Two' }, 'agent'), 2, { score: 45 }), stale)
  // Reconfirmed with the same value: still a newer decision about a newer record.
  const again = save(ready, { state: 'ready', title: 'Two' })
  assert.deepEqual([again.values['state'], again.changed['state']], ['ready', 3])
  assert.throws(() => edit(again, 2, { score: 45 }), stale)
  // A mark refuses a stale edit whatever the column versions say.
  const marked = { ...ready, version: 3 }
  assert.throws(() => edit(marked, 2, { score: 45 }), stale)
})

test('an agent can neither set nor clear a mark, and gets no version hint for trying', () => {
  const ready = save(note(), { state: 'ready' })
  for (const [record, base] of [
    [note(), 1],
    [ready, 2],
    [ready, 1],
  ] as const)
    for (const state of ['open', 'ready', 'closed'])
      assert.throws(() => edit(record, base, { state, score: 20 }, 'agent'), { code: 'forbidden' })
})

test('changing a marked record returns every mark the person did not choose again', () => {
  const both = save(note(), { state: 'ready', check: 'yes' })
  for (const by of ['person', 'agent'] as const) {
    const { record, reset } = edit(both, 2, { score: 45 }, by)
    assert.deepEqual(record.values, { ...note().values, score: 45 })
    assert.deepEqual(reset, ['state', 'check'])
    assert.deepEqual([record.changed['state'], record.changed['check']], [3, 3])
  }
  const kept = edit(both, 2, { score: 45, state: 'ready' })
  assert.deepEqual([kept.record.values['state'], kept.reset], ['ready', ['check']])
  const other = edit(both, 2, { state: 'closed' })
  assert.deepEqual([other.record.values['state'], other.reset], ['closed', ['check']])
  const all = edit(both, 2, { score: 45, state: 'ready', check: 'yes' })
  assert.deepEqual([all.record.values['score'], all.reset], [45, []])
})

test('an edit that changes nothing saves no version and leaves the marks alone', () => {
  const ready = save(note(), { state: 'ready' })
  assert.deepEqual(edit(ready, 2, { score: 15 }, 'agent'), {
    record: ready,
    merged: false,
    reset: [],
  })
  assert.equal(edit(ready, 2, { state: 'ready' }).record.version, 2)
})

test('an empty edit, a false version or an unsound stored record is refused', () => {
  const invalid = { code: 'invalid_input' }
  assert.throws(() => edit(note(), 1, {}), invalid)
  for (const base of [0, -1, 1.5, NaN, Infinity])
    assert.throws(() => edit(note(), base, { score: 20 }), invalid)
  for (const fields of [{ score: 101 }, { note_id: 'x' }, { other: 1 }, { title: 'a', score: -1 }])
    assert.throws(() => edit(note(), 1, fields), invalid)
  const { score: _, ...missing } = note().values
  const { title: __, ...untracked } = note().changed
  for (const change of [
    { values: missing },
    { values: { ...note().values, score: 500 } },
    { values: { ...note().values, note_id: 'x' } },
    { values: { ...note().values, removed: 'x' } },
    { changed: untracked },
    { changed: { ...note().changed, title: 9 } },
    { version: 0 },
  ])
    assert.throws(() => edit({ ...note(), ...change }, 1, { area: 'west' }), {
      message: 'Invalid stored data',
    })
})

test('a date conflicts, merges and returns marks like any other column', () => {
  const change = (record: RecordState, base: number, fields: Fields, by: By = 'person') =>
    changeRecord(dated(), record, { by, base, fields })
  const fields = { title: 'One', score: 15, area: 'east', due: '2026-03-08' }
  const first = newRecord(dated(), { id, by: 'person', fields })
  const moved = change(first, 1, { due: '2026-03-09' }).record
  const both = change(moved, 1, { score: 20 }, 'agent')
  assert.equal(both.merged, true)
  assert.partialDeepStrictEqual(both.record.values, { due: '2026-03-09', score: 20 })
  assert.throws(() => change(moved, 1, { due: '2026-03-10' }), stale)
  assert.equal(change(moved, 2, { due: '2026-03-09' }).record.version, 2)
  const ready = change(first, 1, { state: 'ready' }).record
  assert.throws(() => change(ready, 1, { due: '2026-03-09' }), stale)
  const { record, reset } = change(ready, 2, { due: '2026-03-09' }, 'agent')
  assert.partialDeepStrictEqual(record.values, { due: '2026-03-09', state: 'open' })
  assert.deepEqual(reset, ['state'])
  const unsound = { ...first, values: { ...first.values, due: '2026-02-30' } }
  assert.throws(() => change(unsound, 1, { score: 20 }), { message: 'Invalid stored data' })
})
