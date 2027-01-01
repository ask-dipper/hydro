import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateEditable } from '../src/editable.ts'
import { dated } from './editable-fixture.ts'

test('unique_when compares only exact required values under one real decision', () => {
  const base = dated()
  const extra = { type: 'integer', required: true, min: 0, max: 9 }
  const columns = {
    ...base.columns,
    two: extra,
    three: extra,
    kind: { type: 'string', values: ['a', 'b'], default: 'a' },
  }
  const rule = { columns: ['area', 'due'], where: { state: 'ready' } }
  const define = (unique_when: unknown) => () => validateEditable({ ...base, columns, unique_when })
  for (const valid of [
    rule,
    { ...rule, columns: ['score'] },
    { ...rule, columns: ['area', 'due', 'score', 'two'] },
    { ...rule, where: { check: 'yes' } },
  ])
    assert.deepEqual(define(valid)().unique_when, valid)
  assert.ok(!('unique_when' in validateEditable(base)))
  for (const change of [
    { columns: [] },
    { columns: 'area' },
    { columns: ['area', 'area'] },
    { columns: ['area', 'due', 'score', 'two', 'three'] },
    // The generated key, free text, a default, a mark, then names that are not columns.
    ...['note_id', 'title', 'kind', 'state', 'check', 'missing', 'constructor', 'a.b'].map(
      (key) => ({ columns: ['area', key] }),
    ),
    { where: {} },
    { where: { state: 'ready', check: 'yes' } },
    { where: { state: 'open' } },
    { where: { state: 'missing' } },
    { where: { state: ['ready'] } },
    { where: { kind: 'b' } },
    { where: { area: 'east' } },
    { where: { missing: 'ready' } },
    { where: { constructor: 'ready' } },
    { sql: 'true' },
  ])
    assert.throws(define({ ...rule, ...change }), Error, JSON.stringify(change))
  for (const raw of [null, [], [rule], 'area', true]) assert.throws(define(raw))
})
