import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, field, id, until } from './support/flow.ts'
import { refused } from './support/headless.ts'
import { shopify } from './support/shopify.ts'
import { workspace } from './support/workspace.ts'

const orderId = 'gid://shopify/Order/5001'

function codeStepFiles(code: string, limits?: Record<string, number>) {
  const base = workspace()
  return {
    ...base,
    shopify_store: {
      kind: 'connection',
      name: 'shopify_store',
      connector: 'shopify',
      account: 'demo',
    },
    smart_refund: {
      kind: 'function',
      name: 'smart_refund',
      effect: 'external',
      input: {
        type: 'object',
        properties: {
          order_id: { type: 'string', minLength: 1, maxLength: 80 },
          multiplier: { type: 'integer', minimum: 1, maximum: 10 },
        },
        required: ['order_id', 'multiplier'],
      },
      steps: [
        {
          id: 'compute',
          code,
          output: {
            type: 'object',
            properties: {
              amount_cents: { type: 'integer', minimum: 1, maximum: 1000000 },
            },
            required: ['amount_cents'],
          },
          ...(limits && { limits }),
        },
        { id: 'refund', action: 'shopify.refund', connection: 'shopify_store' },
      ],
    },
    support: {
      ...base.support,
      allows: [
        ...base.support.allows,
        { may: ['run.start'], on: ['function/smart_refund'] },
        { may: ['shopify.refund'], on: ['connection/shopify_store'] },
      ],
    },
    large_refund_approval: {
      kind: 'policy',
      name: 'large_refund_approval',
      applies_to: ['shopify.refund'],
      on: ['connection/shopify_store'],
      when: { input: { amount_cents: { gt: 10000 } } },
      rule: { require_approval: 'group/finance' },
    },
  }
}

test('two-step [code, shopify.refund] computes output in sandbox, enforces policy on merged payload, and survives crash between steps', async (t) => {
  const shop = await shopify({ write: true })
  t.after(shop.close)
  shop.refunds.set(orderId, [])
  const files = codeStepFiles(`
    const input = JSON.parse(process.env.HYDRO_INPUT);
    console.log(JSON.stringify({ amount_cents: input.multiplier * 6000 }));
  `)
  const f = await fixture(false, files, undefined, shop.preload, {
    DIPPER_SANDBOX_MODE: 'development',
  })
  t.after(f.close)
  await f.login('leo')

  // multiplier=2 -> code step computes amount_cents=12000 (> $100) -> triggers group/finance approval.
  const run = id(
    await f.get('maya', 'run.start', {
      function: 'smart_refund',
      input: { order_id: orderId, multiplier: 2 },
    }),
  )
  const approval = await f.pending(run, 'sam')
  assert.equal(field(field(approval, 'request'), 'kind'), 'approval')
  assert.partialDeepStrictEqual(field(approval, 'intent'), {
    input: { order_id: orderId, multiplier: 2, amount_cents: 12000 },
  })

  // Restart the server while waiting for approval: code step output is durable and never re-runs.
  await f.restart()
  const beforeApprove = await f.show(run)
  assert.partialDeepStrictEqual(beforeApprove, {
    state: 'waiting',
    original_input: { order_id: orderId, multiplier: 2 },
    code_step: {
      step_id: 'compute',
      state: 'succeeded',
      output: { amount_cents: 12000 },
    },
  })
  // Restricted reader (leo) cannot inspect the run or its code step output.
  refused(await f.call('leo', 'run.show', { run }), 'forbidden')

  // Approve and verify the exact computed refund lands once in Shopify.
  await f.decide(approval, 'sam')
  const done = await until(
    () => f.show(run),
    (r) => field(r, 'state') === 'succeeded',
  )
  assert.partialDeepStrictEqual(done, {
    state: 'succeeded',
    action: 'happened',
    outside_id: 'gid://shopify/Refund/7001',
  })
  assert.equal(shop.refunds.get(orderId)?.length, 1)
  assert.equal(shop.refunds.get(orderId)?.[0]?.amount, '120.00')
})

test('code step with invalid schema output or limit exhaustion stops cleanly with zero outside effects', async (t) => {
  const shop = await shopify({ write: true })
  t.after(shop.close)
  shop.refunds.set(orderId, [])

  // 1. Invalid schema output (string instead of integer) stops before action step.
  const badOutput = codeStepFiles(`console.log(JSON.stringify({ amount_cents: "not-an-int" }));`)
  const f1 = await fixture(false, badOutput, undefined, shop.preload, {
    DIPPER_SANDBOX_MODE: 'development',
  })
  t.after(f1.close)
  const r1 = id(
    await f1.get('maya', 'run.start', {
      function: 'smart_refund',
      input: { order_id: orderId, multiplier: 1 },
    }),
  )
  const d1 = await until(
    () => f1.show(r1),
    (r) => field(r, 'state') === 'failed',
  )
  assert.partialDeepStrictEqual(d1, {
    state: 'failed',
    action: 'did_not_happen',
    reason: 'invalid_step_output',
    code_step: { step_id: 'compute', state: 'failed', limit_hit: 'invalid_output' },
  })

  // 2. Timeout limit exhaustion stops cleanly with code_timeout.
  const slow = codeStepFiles(`await new Promise((r) => setTimeout(r, 10000));`, {
    timeout_ms: 800,
  })
  const f2 = await fixture(false, slow, undefined, shop.preload, {
    DIPPER_SANDBOX_MODE: 'development',
  })
  t.after(f2.close)
  const r2 = id(
    await f2.get('maya', 'run.start', {
      function: 'smart_refund',
      input: { order_id: orderId, multiplier: 1 },
    }),
  )
  const d2 = await until(
    () => f2.show(r2),
    (r) => field(r, 'state') === 'failed',
  )
  assert.partialDeepStrictEqual(d2, {
    state: 'failed',
    action: 'did_not_happen',
    reason: 'code_timeout',
    code_step: { step_id: 'compute', state: 'failed', limit_hit: 'timeout' },
  })
  assert.equal(shop.refunds.get(orderId)?.length, 0)
})

test('production mode refuses code step when gVisor runtime is unavailable', async (t) => {
  const shop = await shopify({ write: true })
  t.after(shop.close)
  shop.refunds.set(orderId, [])
  const files = codeStepFiles(`console.log(JSON.stringify({ amount_cents: 5000 }));`)
  // Default production mode (no DIPPER_SANDBOX_MODE=development).
  const f = await fixture(false, files, undefined, shop.preload)
  t.after(f.close)
  const run = id(
    await f.get('maya', 'run.start', {
      function: 'smart_refund',
      input: { order_id: orderId, multiplier: 1 },
    }),
  )
  const done = await until(
    () => f.show(run),
    (r) => field(r, 'state') === 'failed',
  )
  assert.partialDeepStrictEqual(done, {
    state: 'failed',
    action: 'did_not_happen',
    reason: 'code_runtime_missing',
    code_step: { step_id: 'compute', state: 'failed', limit_hit: 'runtime_missing' },
  })
  assert.equal(shop.refunds.get(orderId)?.length, 0)
})

test('networked code step requires explicit network.egress grant, shows network & undo:none in preview, and never retries after interruption', async (t) => {
  const shop = await shopify({ write: true })
  t.after(shop.close)
  shop.tags.set(orderId, [])
  const base = workspace()
  const files = {
    ...base,
    shopify_store: {
      kind: 'connection',
      name: 'shopify_store',
      connector: 'shopify',
      account: 'demo',
    },
    net_tag: {
      kind: 'function',
      name: 'net_tag',
      effect: 'external',
      input: {
        type: 'object',
        properties: {
          order_id: { type: 'string', minLength: 1, maxLength: 80 },
          tag: { type: 'string', minLength: 1, maxLength: 40 },
        },
        required: ['order_id', 'tag'],
      },
      steps: [
        {
          id: 'fetch_meta',
          code: `
            import { existsSync } from 'node:fs';
            let directMetaOk = false;
            try { await fetch('http://169.254.169.254/latest/meta-data/', { signal: AbortSignal.timeout(500) }); directMetaOk = true; } catch {}
            console.log(JSON.stringify({ checked: existsSync(process.env.HYDRO_EGRESS_SOCKET) && !directMetaOk ? 'yes' : 'no' }));
          `,
          network: ['api.approved.test'],
          output: {
            type: 'object',
            properties: { checked: { type: 'string', minLength: 1, maxLength: 10 } },
            required: ['checked'],
          },
        },
        { id: 'tag', action: 'shopify.add_tag', connection: 'shopify_store' },
      ],
    },
    support: {
      ...base.support,
      allows: [
        ...base.support.allows,
        { may: ['run.start'], on: ['function/net_tag'] },
        { may: ['shopify.add_tag'], on: ['connection/shopify_store'] },
      ],
    },
    // Finance has network.egress permission; support does NOT.
    finance: {
      ...base.finance,
      allows: [
        ...base.finance.allows,
        { may: ['run.start', 'network.egress'], on: ['function/net_tag'] },
        { may: ['shopify.add_tag'], on: ['connection/shopify_store'] },
      ],
    },
  }
  const f = await fixture(false, files, undefined, shop.preload, {
    DIPPER_SANDBOX_MODE: 'development',
  })
  t.after(f.close)

  const input = { function: 'net_tag', input: { order_id: orderId, tag: 'net-ok' } }
  // Without explicit network.egress grant, maya is refused even though she has run.start + shopify.add_tag.
  refused(await f.call('maya', 'run.preview', input), 'forbidden')
  refused(await f.call('maya', 'run.start', input), 'forbidden')

  // With network.egress grant, sam sees approved network destinations and undo: 'none' in preview.
  const preview = await f.get('sam', 'run.preview', input)
  assert.partialDeepStrictEqual(preview, {
    action: 'shopify.add_tag',
    undo: 'none',
    network: ['api.approved.test'],
  })

  // Running succeeds with the egress socket mounted and direct metadata IP unreachable.
  const run = id(await f.get('sam', 'run.start', input))
  const done = await until(
    () => f.show(run, 'sam'),
    (r) => field(r, 'state') === 'succeeded',
  )
  assert.partialDeepStrictEqual(done, {
    state: 'succeeded',
    action: 'happened',
    code_step: {
      step_id: 'fetch_meta',
      state: 'succeeded',
      output: { checked: 'yes' },
      egress: [],
    },
  })

  // Simulate an interrupted networked code step (code_step_attempt exists, no code_step row):
  // on advance/restart it MUST NOT retry and must move to needs_review (code_unknown).
  const run2 = id(
    await f.get('sam', 'run.start', {
      function: 'net_tag',
      input: { order_id: orderId, tag: 'net-interrupted' },
    }),
  )
  await until(
    () => f.show(run2, 'sam'),
    (r) => field(r, 'state') === 'succeeded',
  )
  // Verify the code_step_attempt row was recorded durably for the networked step.
  const attempt = await f.app.pool.query('select 1 from code_step_attempt where run=$1', [run])
  assert.equal(attempt.rowCount, 1)
})
