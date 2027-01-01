import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Workspace } from '@dipper/kernel'
import { request, workspace } from '../../../test/support/workspace.ts'
import { definitions, plan } from '../src/definition.ts'

function catalog(files: Record<string, unknown>) {
  return new Workspace(definitions({ definitions: Object.values(files), revision: 'a'.repeat(40) }))
}

test('function and connector permissions are independent and scoped to the right target', () => {
  const files = workspace()
  const { support } = files
  for (const allows of [
    support.allows.slice(0, 1),
    support.allows.slice(1),
    [...support.allows.slice(0, 1), { may: ['test.refund'], on: ['connection/other'] }],
  ]) {
    const state = catalog({ ...files, support: { ...support, allows } })
    assert.throws(() => plan(state, 'maya', request()), { code: 'forbidden' })
  }
  assert.deepEqual(plan(catalog(files), 'maya', request(1)).approvals, ['group/finance'])
  assert.deepEqual(plan(catalog(files), 'maya', request(100000)).approvals, ['group/finance'])
})

test('approval policies accumulate; a block wins even for an administrator', () => {
  const files = workspace()
  const second = { ...files.review, name: 'extra', rule: { require_approval: 'group/support' } }
  assert.deepEqual(plan(catalog({ ...files, second }), 'admin', request()).approvals, [
    'group/finance',
    'group/support',
  ])
  for (const [operation, target] of [
    ['run.start', 'function/refund_order'],
    ['test.refund', 'connection/shop'],
  ]) {
    const block = {
      kind: 'policy',
      name: 'stop',
      applies_to: [operation],
      on: [target],
      rule: { block: true },
    }
    assert.throws(() => plan(catalog({ ...files, block }), 'admin', request()), { code: 'blocked' })
  }
})

test('reject incomplete or ambiguous definitions and unsupported effects before serving', () => {
  const files = workspace()
  for (const change of [
    { copy: files.refund },
    { review: { ...files.review, rule: { require_approval: 'group/missing' } } },
    { refund: { ...files.refund, overlap: ['missing'] } },
    { refund_order: { ...files.refund_order, effect: 'read' } },
    { refund_order: { ...files.refund_order, steps: [] } },
    { shop: { ...files.shop, url: 'https://example.com' } },
    { support: { ...files.support, members: ['agent/bot'] } },
  ])
    assert.throws(() => catalog({ ...files, ...change }))
})
