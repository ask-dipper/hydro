import { randomBytes } from 'node:crypto'

export function person(name: string) {
  return { name, email: name + '@example.com', password: randomBytes(20).toString('hex') }
}

const group = (
  name: string,
  members: string[],
  allows: { may: string[]; on: string[] }[] = [],
) => ({
  kind: 'group',
  name,
  members: members.map((p) => 'person/' + p),
  allows,
})
export function workspace() {
  return {
    admins: group('admins', ['admin']),
    support: group(
      'support',
      ['maya', 'leo'],
      [
        { may: ['run.start'], on: ['function/refund_order'] },
        { may: ['test.refund'], on: ['connection/shop'] },
      ],
    ),
    finance: group('finance', ['sam'], [{ may: ['action.settle'], on: ['connection/shop'] }]),
    review: {
      kind: 'policy',
      name: 'review',
      applies_to: ['test.refund'],
      on: ['connection/shop'],
      rule: { require_approval: 'group/finance' },
    },
    shop: { kind: 'connection', name: 'shop', connector: 'test', account: 'sandbox' },
    refund: { kind: 'test_action', name: 'refund', overlap: ['order'], remembered_seconds: 3600 },
    refund_order: {
      kind: 'function',
      name: 'refund_order',
      effect: 'external',
      input: {
        type: 'object',
        required: ['order', 'amount_cents'],
        properties: {
          order: { type: 'string', minLength: 1, maxLength: 64 },
          amount_cents: { type: 'integer', minimum: 1, maximum: 100000 },
        },
      },
      steps: [{ id: 'refund', action: 'test.refund', connection: 'shop' }],
    },
  }
}
export const request = (amount_cents = 5000, order = '1042') => ({
  function: 'refund_order',
  input: { order, amount_cents },
})
