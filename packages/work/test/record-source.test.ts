import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Workspace } from '@dipper/kernel'
import { definitions } from '../src/definition.ts'
import { canPublish } from '../src/patch.ts'
import { plans } from '../../../test/support/plans.ts'

test('only the generated key defines overlap, and only a human mark can authorize a record action', () => {
  const files = plans()
  const check = (patch: object = {}) =>
    definitions({ revision: '1'.repeat(40), definitions: Object.values({ ...files, ...patch }) })
  assert.doesNotThrow(() => check())
  const { send, announce } = files
  // One extra column, and an action input that reads it.
  const starts = (column: object, field: object) => ({
    plans: { ...files.plans, columns: { ...files.plans.columns, starts: column } },
    announce: {
      ...announce,
      input: {
        ...announce.input,
        required: [...announce.input.required, 'starts'],
        properties: { ...announce.input.properties, starts: field },
      },
    },
  })
  const dateColumn = { type: 'date', required: true }
  const textColumn = { type: 'string', required: true, maxLength: 10 }
  const textField = { type: 'string', minLength: 10, maxLength: 10 }
  assert.doesNotThrow(() => check({ plans: starts(dateColumn, {}).plans }))
  assert.doesNotThrow(() => check(starts(dateColumn, { type: 'date' })))
  assert.doesNotThrow(() => check(starts(textColumn, textField)))
  // Text that looks like a day was never checked as one, and a day must not lose its meaning.
  for (const mixed of [starts(dateColumn, textField), starts(textColumn, { type: 'date' })])
    assert.throws(() => check(mixed), /compatible record columns/)
  const where = (where: object) => ({
    announce: { ...announce, acts_on: { dataset: 'plans', where } },
  })
  const [prompt, action] = announce.steps
  assert.ok(prompt && 'input' in prompt && action)
  const response = {
    ...prompt,
    input: {
      ...prompt.input,
      schema: {
        type: 'object',
        required: ['status'],
        properties: { status: { type: 'string', minLength: 1, maxLength: 12 } },
      },
    },
  }
  for (const bad of [
    { send: { ...send, overlap: ['plan_id', 'discount'] } },
    { send: { ...send, overlap: ['discount'] } },
    where({}),
    where({ status: 'draft' }),
    where({ status: 'almost' }),
    where({ region: 'east' }),
    where({ status: 'ready', region: 'east' }),
    { announce: { ...announce, steps: [response, action] } },
    { announce: { ...announce, acts_on: { dataset: 'missing', where: { status: 'ready' } } } },
    {
      announce: {
        ...announce,
        input: {
          ...announce.input,
          properties: {
            ...announce.input.properties,
            discount: { type: 'string', minLength: 1, maxLength: 2 },
          },
        },
      },
    },
    {
      manual: {
        kind: 'routine',
        name: 'manual',
        function: 'announce',
        run_as: 'service/clock',
        trigger: { manual: true },
        overlap: 'allow',
      },
    },
  ])
    assert.throws(() => check(bad), JSON.stringify(bad))
})

test('ordinary function publishing cannot add, redirect or remove a read from an editable record', () => {
  const files = plans(false)
  files.editors.allows.push({ may: ['change.publish'], on: ['workspace/current'] })
  const ws = new Workspace(
    definitions({ revision: '2'.repeat(40), definitions: Object.values(files) }),
  )
  const bound = files.announce
  const plain = {
    kind: bound.kind,
    name: bound.name,
    effect: bound.effect,
    input: bound.input,
    steps: bound.steps,
  }
  const edit = (before: typeof plain | null, after: typeof plain | null) => [
    { target: 'function/announce', before, after },
  ]
  assert.equal(canPublish(ws, 'maya', edit(null, plain)), true)
  for (const other of [null, plain, bound]) {
    assert.equal(canPublish(ws, 'maya', edit(other, bound)), false)
    assert.equal(canPublish(ws, 'maya', edit(bound, other)), false)
    assert.equal(canPublish(ws, 'admin', edit(other, bound)), true)
  }
})
