import assert from 'node:assert/strict'
import { test } from 'node:test'
import { name, object, Type, validateSnapshot, Workspace } from '../src/index.ts'

const data = object({
  kind: Type.Literal('dataset'),
  name,
  columns: object({ channel: name, subtotal: name, id: name }),
})
const schema = new Map([['dataset', data]])
const team = (name: string, ...members: string[]) => ({ kind: 'group', name, members, allows: [] })
const orders = {
  kind: 'dataset',
  name: 'orders',
  columns: { channel: 'string', id: 'string', subtotal: 'decimal' },
}
const scope = (...limits: unknown[]) =>
  new Workspace(
    validateSnapshot(
      {
        revision: 'a'.repeat(40),
        definitions: [
          orders,
          { ...orders, name: 'orders2' },
          team('admins', 'person/root'),
          team('finance', 'person/sam'),
          team('retail', 'person/sam', 'person/maya', 'service/sales'),
          team('support', 'person/maya'),
          { kind: 'service', name: 'sales', title: 'Sales', owner: 'group/retail' },
          ...limits,
        ],
      },
      schema,
    ),
  )

const channel = {
  kind: 'policy',
  name: 'mall',
  hide: ['dataset/orders'],
  rows: { channel: 'mall' },
  who: ['group/retail'],
  except: ['group/finance'],
}
const contact = {
  kind: 'policy',
  name: 'hide_id',
  hide: ['dataset/orders.id', 'dataset/orders2.channel'],
}
test('every matching restriction survives group unions and administrator or service access', () => {
  const w = scope(
    channel,
    contact,
    {
      ...channel,
      name: 'house',
      rows: { channel: 'house' },
      who: ['group/everyone'],
      except: ['group/support'],
    },
    { ...channel, name: 'again', except: ['group/finance'] },
    { ...contact, name: 'totals', hide: ['dataset/orders.subtotal'], except: ['group/finance'] },
  )
  assert.deepEqual(w.dataLimits('root', 'dataset/orders'), {
    columns: ['id', 'subtotal'],
    hiddenChannels: ['house'],
  })
  assert.deepEqual(w.dataLimits('sam', 'dataset/orders'), {
    columns: ['id'],
    hiddenChannels: ['house'],
  })
  assert.deepEqual(w.dataLimits('maya', 'dataset/orders'), {
    columns: ['id', 'subtotal'],
    hiddenChannels: ['mall'],
  })
  assert.deepEqual(w.dataLimits({ service: 'sales' }, 'dataset/orders'), {
    columns: ['id', 'subtotal'],
    hiddenChannels: ['house', 'mall'],
  })
  assert.deepEqual(w.dataLimits('maya', 'dataset/orders2'), {
    columns: ['channel'],
    hiddenChannels: [],
  })
  assert.equal(w.allows('sam', 'dataset.query', 'dataset/orders'), false)
  assert.deepEqual(w.policies('dataset.query', 'dataset/orders'), [])
})
test('reject a missing dependency or an unsupported restriction instead of ignoring it', () => {
  for (const patch of [
    { hide: ['dataset/missing'] },
    { hide: ['dataset/orders.id'] },
    { rows: {} },
    { rows: { channel: ['pos'] } },
    { who: [] },
    { who: ['group/bad'] },
    { except: ['group/bad'] },
    { who: ['person/sam'] },
    { rule: { block: true } },
  ])
    assert.throws(() => scope({ ...channel, ...patch }))
  for (const hide of [
    [],
    ['dataset/orders'],
    ['dataset/orders.ghost'],
    ['dataset/ordersAid'],
    ['dataset/missing.id'],
    ['dataset/orders.constructor'],
  ])
    assert.throws(() => scope({ ...contact, hide }))
})
