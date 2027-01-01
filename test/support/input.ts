import { workspace } from './workspace.ts'
export function withInput(from = 'person/leo', expires_in = '1d') {
  const w = workspace()
  const prompt = {
    id: 'address',
    input: {
      ask: 'Where should we deliver? Enter the destination code, not a password.',
      from,
      expires_in,
      schema: {
        type: 'object',
        required: ['destination'],
        properties: {
          destination: { type: 'string', minLength: 2, maxLength: 32 },
        },
      },
    },
  }
  const fn = { ...w.refund_order, steps: [prompt, ...w.refund_order.steps] }
  w.support.allows.push({ may: ['input.answer'], on: ['function/refund_order'] })
  return {
    ...w,
    refund_order: fn,
    responders: {
      kind: 'group',
      name: 'responders',
      members: ['person/leo', 'person/maya', 'person/sam'],
      allows: [{ may: ['input.answer'], on: ['function/refund_order'] }],
    },
  }
}
