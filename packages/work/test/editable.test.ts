import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateEditable } from '../src/editable.ts'
import { newRecord } from '../src/record-edit.ts'
import { dated, id, notes } from './editable-fixture.ts'

const invalid = { code: 'invalid_input' }

test('an editable dataset must be closed, bounded and able to return every mark to a default', () => {
  assert.deepEqual(validateEditable(notes()), notes())
  assert.deepEqual(validateEditable(dated()), dated())
  const { columns } = notes()
  const choice = { type: 'string', values: ['open', 'done'] }
  const text = { type: 'string', required: true, maxLength: 10 }
  const date = { type: 'date', required: true }
  const many = (n: number) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}`, text] as const))
  assert.ok(validateEditable({ ...notes(), columns: { note_id: columns.note_id, ...many(31) } }))
  for (const change of [
    { kind: 'table' },
    { name: 'Not A Name' },
    { description: ' ' },
    { editable: false },
    { produced_by: 'function/load' },
    { grain: [] },
    { grain: ['title'] },
    { grain: ['note_id', 'title'] },
    { columns: { note_id: columns.note_id } },
    { columns: { note_id: columns.note_id, ...many(32) } },
    { columns: { ...columns, other_id: columns.note_id } },
    { columns: { title: text, state: choice } },
    { columns: JSON.parse('{"__proto__":{"type":"string","generated":true}}') as unknown },
    ...['constructor', 'prototype', 'Title', 'a-b'].map((key) => ({
      columns: { ...columns, [key]: text },
    })),
    ...[
      null,
      { type: 'number', required: true },
      { type: 'string' },
      { ...text, required: false },
      { ...text, maxLength: 0 },
      { ...text, maxLength: 4097 },
      { ...text, needs_person: true },
      { ...text, pattern: '(a+)+$' },
      { type: 'integer', required: true, min: 0 },
      { type: 'integer', required: true, min: 2, max: 1 },
      { type: 'integer', required: true, min: 0.5, max: 1 },
      { type: 'integer', required: true, min: 0, max: Infinity },
      { type: 'integer', required: true, min: 0, max: 2 ** 53 },
      { type: 'date' },
      { type: 'date', generated: true },
      { ...date, required: false },
      { ...date, maxLength: 10 },
      { ...date, min: '2026-01-01' },
      { ...date, timezone: 'UTC' },
      { ...date, needs_person: true },
      { type: 'date', default: '2026-01-01' },
      choice,
      { ...choice, required: true, default: 'open' },
      { ...choice, required: true, needs_person: true },
      { ...choice, needs_person: true },
      { ...choice, default: 'other' },
      { ...choice, default: 'open', needs_person: false },
      { ...choice, values: ['open'], default: 'open' },
      { ...choice, values: ['open', 'open'], default: 'open' },
    ].map((extra) => ({ columns: { ...columns, extra } })),
  ])
    assert.throws(() => validateEditable({ ...notes(), ...change }), Error, JSON.stringify(change))
  for (const raw of [undefined, null, [], 'dataset', {}]) assert.throws(() => validateEditable(raw))
})

test('a new record takes the platform ID and defaults, and needs every required value', () => {
  const fields = { title: 'One', score: 15, area: 'east' }
  const record = newRecord(notes(), { id, by: 'agent', fields })
  assert.equal(record.version, 1)
  assert.deepEqual(record.values, { note_id: id, ...fields, state: 'open', check: 'no' })
  assert.deepEqual(new Set(Object.values(record.changed)), new Set([1]))
  assert.deepEqual(Object.keys(record.changed), Object.keys(notes().columns))
  const { title: _, ...untitled } = fields
  assert.throws(() => newRecord(notes(), { id, by: 'person', fields: untitled }), invalid)
  assert.throws(() => newRecord(notes(), { id, by: 'person', fields: {} }), invalid)
  assert.throws(() => newRecord(notes(), { id: 'mine', by: 'person', fields }))
})

test('values are exact: nothing is coerced, trimmed, shortened or stored in disguise', () => {
  const create = (changes: Record<string, unknown>) => () =>
    newRecord(notes(), {
      id,
      by: 'person',
      // Callers send unchecked JSON, whatever the type says.
      fields: { title: 'One', score: 1, area: 'east', ...changes } as Record<
        string,
        string | number
      >,
    })
  for (const title of ['x'.repeat(20), ' kept ', 'two\nlines\tand tab', '😀'.repeat(10)])
    assert.equal(create({ title })().values['title'], title)
  for (const score of [0, 100]) assert.equal(create({ score })().values['score'], score)
  for (const [key, values] of Object.entries({
    title: ['', ' \n', 'x'.repeat(21), 'a\0b', 'a\u001b[2Jb', 'a\u009bb', '\ud800', 5, null, ['a']],
    score: [-1, 101, 1.5, NaN, Infinity, -0, '15', true, null],
    area: ['', 'East', 'north', 'constructor', null],
    state: ['Ready', null],
    note_id: [id],
    unknown: ['x'],
    constructor: ['x'],
  }))
    for (const value of values)
      assert.throws(create({ [key]: value }), invalid, `${key} ${JSON.stringify(value)}`)
  for (const text of ['{"__proto__":"x"}', '[]', '"x"', 'null'])
    assert.throws(
      () =>
        newRecord(notes(), {
          id,
          by: 'person',
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- deliberately invalid input
          fields: JSON.parse(text) as Record<string, string>,
        }),
      invalid,
      text,
    )
})

test('a date is one real calendar day in one spelling, never a time, a phrase or a moved day', () => {
  const create = (due: unknown) => () => {
    const given = { title: 'One', score: 1, area: 'east', due }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- callers send unchecked JSON
    return newRecord(dated(), { id, by: 'agent', fields: given as Record<string, string | number> })
  }
  for (const due of ['2026-03-08', '2028-02-29', '2000-02-29', '0001-01-01', '9999-12-31'])
    assert.equal(create(due)().values['due'], due)
  for (const due of [
    'someday',
    '',
    '2026-02-29',
    '1900-02-29',
    '2026-04-31',
    '2026-13-01',
    '2026-00-10',
    '2026-01-00',
    '0000-01-01',
    '-000001-01-01',
    '+002026-03-08',
    '2026-3-8',
    '20260308',
    '2026/03/08',
    '08-03-2026',
    '2026-W10-7',
    ' 2026-03-08',
    '2026-03-08\n',
    '2026-03-08Z',
    '2026-03-08T00:00:00Z',
    '2026-03-08+00:00',
    '2026-03-08[America/Denver]',
    '2026-03-08[u-ca=iso8601]',
    '２０２６-03-08',
    20260308,
    null,
    undefined,
    ['2026-03-08'],
  ])
    assert.throws(create(due), invalid, JSON.stringify(due))
})
