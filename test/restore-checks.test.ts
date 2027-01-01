import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkRows, reconcile } from './support/restore.ts'

test('an outside effect is recorded, missing its send or missing its request', () => {
  const entry = (run: string, key: string, action: string) => ({
    run,
    key,
    outside: action === 'happened' ? 'outside_' + key : null,
    action,
    state: 'waiting',
    revision: 'a',
    workflow: 'PENDING',
    attempts: 0,
    decisions: [],
  })
  const runs = [
    entry('done', 'k1', 'happened'),
    entry('waiting', 'k2', 'ready'),
    entry('cut_off', 'k3', 'sending'),
    entry('unsent', 'k5', 'ready'),
  ]
  const effects = ['k1', 'k2', 'k3', 'k4'].map((key) => ({ key, id: 'outside_' + key }))
  assert.deepEqual(
    reconcile(effects, { runs }).map(({ key, finding, run }) => [key, finding, run]),
    [
      ['k1', 'recorded', 'done'],
      ['k2', 'missing_send', 'waiting'],
      ['k3', 'missing_send', 'cut_off'],
      ['k4', 'missing_request', null],
    ],
  )
})

test('a matching key alone cannot verify an outside receipt', () => {
  const effect = { key: 'k', id: 'new' }
  const done = {
    key: 'k',
    outside: 'other',
    action: 'happened',
    run: 'r',
    attempts: 1,
    decisions: [],
    state: 'succeeded',
    revision: 'old',
    workflow: 'SUCCESS',
  }
  assert.deepEqual(reconcile([effect], { runs: [done] }), [
    { ...effect, finding: 'outside_id_differs', run: 'r' },
  ])
})

test('a missing, added or changed table is named', () => {
  const same = { rows: 1, digest: 'a' }
  const expected = { same, lost: same, changed: same }
  assert.deepEqual(checkRows(expected, expected), [])
  assert.deepEqual(checkRows(expected, { same, added: same, changed: { rows: 1, digest: 'b' } }), [
    { code: 'rows_differ', detail: ['added', 'changed', 'lost'] },
  ])
})
