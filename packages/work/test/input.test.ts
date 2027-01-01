import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Workspace } from '@dipper/kernel'
import { definitions, lifetime, plan, validateInput } from '../src/definition.ts'
import { canPublish } from '../src/patch.ts'
import { withInput } from '../../../test/support/input.ts'
import { workspace, request } from '../../../test/support/workspace.ts'

function example() {
  const files = withInput()
  const [step, action] = files.refund_order.steps
  assert.ok(step && 'input' in step)
  assert.ok(action && 'action' in action)
  const check = (steps: unknown[]) =>
    new Workspace(
      definitions({
        revision: '9'.repeat(40),
        definitions: Object.values({ ...files, refund_order: { ...files.refund_order, steps } }),
      }),
    )
  return { files, step, action, check }
}
test('an input step must finish before dispatch, add only new fields and expire within a week', () => {
  const { step, action, check } = example()
  const change = (patch: object) => ({ ...step, input: { ...step.input, ...patch } })
  const destination = step.input.schema.properties.destination
  for (const bad of [
    { from: 'agent/helper' },
    { from: 'service/auto' },
    { ask: '  ' },
    { expires_in: '0s' },
    { expires_in: '8d' },
    { expires_in: '604801s' },
    { expires_in: '-1s' },
    { schema: { ...step.input.schema, required: [] } },
    {
      schema: {
        ...step.input.schema,
        properties: { destination: { ...destination, maxLength: 1 } },
      },
    },
    { schema: { ...step.input.schema, properties: { order: destination }, required: ['order'] } },
  ]) {
    assert.throws(() => check([change(bad), action]))
  }
  for (const steps of [
    [action, step],
    [step, step, action],
    [{ ...step, id: action.id }, action],
    [step],
  ])
    assert.throws(() => check(steps))
  for (const expires_in of ['604800s', '10080m', '168h', '7d']) {
    assert.equal(lifetime(expires_in), 604800)
    const prompt = change({ expires_in })
    assert.deepEqual(plan(check([prompt, action]), 'maya', request()).prompt, prompt)
  }
})
test('the right to publish plain functions cannot add, change or remove a request for data', () => {
  const { files, step, action, check } = example()
  files.support.allows.push({ may: ['change.publish'], on: ['workspace/current'] })
  const active = check([step, action])
  const original = workspace().refund_order
  const changes = (
    a: typeof original | typeof files.refund_order | null,
    b: typeof original | typeof files.refund_order | null,
  ) => [{ target: 'function/refund_order', before: a, after: b }]
  assert.equal(canPublish(active, 'maya', changes(null, original)), true)
  for (const other of [null, original, files.refund_order]) {
    assert.equal(canPublish(active, 'maya', changes(other, files.refund_order)), false)
    assert.equal(canPublish(active, 'maya', changes(files.refund_order, other)), false)
    assert.equal(canPublish(active, 'admin', changes(other, files.refund_order)), true)
  }
})

test('a date field takes only a real day, has no bounds and never shares an overlap key with text', () => {
  const { files, step, action, check } = example()
  const form = {
    type: 'object' as const,
    required: ['due'],
    properties: { due: { type: 'date' as const } },
  }
  const prompt = { ...step, input: { ...step.input, schema: form } }
  assert.deepEqual(plan(check([prompt, action]), 'maya', request()).prompt, prompt)
  for (const extra of [{ minLength: 10, maxLength: 10 }, { minimum: 1 }, { timezone: 'UTC' }]) {
    const schema = { ...form, properties: { due: { type: 'date', ...extra } } }
    assert.throws(() => check([{ ...step, input: { ...step.input, schema } }, action]))
  }
  assert.doesNotThrow(() => validateInput(form, { due: '2028-02-29' }))
  for (const due of ['someday', '2026-02-30', '2026-03-08T00:00:00Z', '0000-01-01', 20260308])
    assert.throws(() => validateInput(form, { due }), { code: 'invalid_input' }, String(due))
  assert.throws(() => validateInput(form, {}), { code: 'invalid_input' })
  const { refund_order } = files
  const dated = {
    ...refund_order,
    name: 'dated',
    input: {
      ...refund_order.input,
      properties: { ...refund_order.input.properties, order: { type: 'date' } },
    },
  }
  const mixed = Object.values({ ...files, dated })
  assert.throws(
    () => definitions({ revision: '9'.repeat(40), definitions: mixed }),
    /Incompatible overlap field types/,
  )
})
