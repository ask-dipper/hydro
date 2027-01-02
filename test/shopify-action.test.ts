import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, field, id, until } from './support/flow.ts'
import { refused, result } from './support/headless.ts'
import { shopify } from './support/shopify.ts'
import { workspace } from './support/workspace.ts'

const orderId = 'gid://shopify/Order/1001'

function shopFiles() {
  const base = workspace()
  return {
    ...base,
    shopify_store: {
      kind: 'connection',
      name: 'shopify_store',
      connector: 'shopify',
      account: 'demo',
    },
    tag_order: {
      kind: 'function',
      name: 'tag_order',
      effect: 'external',
      input: {
        type: 'object',
        properties: {
          order_id: { type: 'string', minLength: 1, maxLength: 80 },
          tag: { type: 'string', minLength: 1, maxLength: 40 },
        },
        required: ['order_id', 'tag'],
      },
      steps: [{ id: 'tag', action: 'shopify.add_tag', connection: 'shopify_store' }],
    },
    support: {
      ...base.support,
      allows: [
        ...base.support.allows,
        { may: ['run.start'], on: ['function/tag_order'] },
        {
          may: ['shopify.add_tag', 'shopify.remove_tag', 'connection.test'],
          on: ['connection/shopify_store'],
        },
      ],
    },
    finance: {
      ...base.finance,
      allows: [
        ...base.finance.allows,
        { may: ['action.settle', 'shopify.remove_tag'], on: ['connection/shopify_store'] },
      ],
    },
    tag_policy: {
      kind: 'policy',
      name: 'tag_approval',
      applies_to: ['shopify.add_tag'],
      on: ['connection/shopify_store'],
      rule: { require_approval: 'group/finance' },
    },
  }
}

test('shopify.add_tag previews undo, runs with approval, undoes cleanly, and stops undo on external drift', async (t) => {
  const shop = await shopify({ write: true })
  t.after(shop.close)
  shop.tags.set(orderId, ['existing'])
  const f = await fixture(false, shopFiles(), undefined, shop.preload)
  t.after(f.close)

  const input = { function: 'tag_order', input: { order_id: orderId, tag: 'vip-review' } }
  const preview = await f.get('maya', 'run.preview', input)
  assert.partialDeepStrictEqual(preview, {
    action: 'shopify.add_tag',
    connection: 'connection/shopify_store',
    account: 'demo',
    undo: 'shopify.remove_tag',
    approvals: ['group/finance'],
  })

  const run = id(await f.get('maya', 'run.start', input))
  await f.decide(await f.pending(run))
  const done = await until(
    () => f.show(run),
    (r) => field(r, 'state') === 'succeeded',
  )
  assert.partialDeepStrictEqual(done, {
    state: 'succeeded',
    action: 'happened',
    outside_id: orderId,
  })
  assert.deepEqual(shop.tags.get(orderId), ['existing', 'vip-review'])

  // Mutate the order outside Hydro: undo must stop and show the diff with zero tagsRemove calls.
  shop.tags.set(orderId, ['existing', 'outside-edit', 'vip-review'])
  const drifted = result(
    await f.call('maya', 'action.undo', { run }, undefined, f.users.maya.password),
  )
  assert.partialDeepStrictEqual(drifted, {
    original_run: run,
    undo_action: 'shopify.remove_tag',
    state: 'drifted',
    outside_id: null,
    diff: {
      expected: ['existing', 'vip-review'],
      actual: ['existing', 'outside-edit', 'vip-review'],
      reason: 'tags_changed',
    },
  })
  assert.equal(shop.attempts.filter((a) => a.kind === 'tags_remove').length, 0)

  // Restore exact expected state: undo succeeds and removes only the added tag.
  shop.tags.set(orderId, ['existing', 'vip-review'])
  const undone = result(
    await f.call('maya', 'action.undo', { run }, undefined, f.users.maya.password),
  )
  assert.partialDeepStrictEqual(undone, {
    original_run: run,
    undo_action: 'shopify.remove_tag',
    state: 'happened',
    outside_id: orderId,
  })
  assert.deepEqual(shop.tags.get(orderId), ['existing'])

  // A second undo is refused as stale.
  refused(await f.call('maya', 'action.undo', { run }, undefined, f.users.maya.password), 'stale')

  // Because the first run was undone, a fresh request for the same tag needs no overlap confirmation.
  const second = id(await f.get('maya', 'run.start', input))
  const secondPending = await f.pending(second)
  assert.equal(field(field(secondPending, 'request'), 'kind'), 'approval')
})

test('interrupted shopify.add_tag enters unknown, action.lookup inspects Shopify, and human settles', async (t) => {
  const shop = await shopify({ write: true })
  t.after(shop.close)
  shop.tags.set(orderId, [])
  const f = await fixture(false, shopFiles(), undefined, shop.preload)
  t.after(f.close)

  const input = { function: 'tag_order', input: { order_id: orderId, tag: 'flagged' } }
  const run = id(await f.get('maya', 'run.start', input))
  // Pass orderTags pre-check, pass identity check inside addOrderTag, then drop after tagsAdd commits.
  shop.next('pass')
  shop.next('pass')
  shop.next('drop_after_write')
  await f.decide(await f.pending(run))
  const review = await until(
    () => f.show(run),
    (r) => field(r, 'state') === 'needs_review',
  )
  assert.partialDeepStrictEqual(review, {
    state: 'needs_review',
    action: 'unknown',
    outside_id: null,
  })

  // Cannot undo an unknown action before settling.
  refused(await f.call('maya', 'action.undo', { run }, undefined, f.users.maya.password), 'stale')

  // Only a settlement-authorized reviewer can call action.lookup.
  refused(await f.call('maya', 'action.lookup', { run }), 'forbidden')
  const evidence = await f.get('sam', 'action.lookup', { run })
  assert.deepEqual(evidence, {
    run,
    found: true,
    order_id: orderId,
    tags: ['flagged'],
    tag_present: true,
    updated_at: '2027-01-02T03:00:00Z',
  })

  // Human settles with the Shopify order GID and evidence reference.
  result(
    await f.call(
      'sam',
      'action.settle',
      { run, outcome: 'happened', outside_id: orderId, evidence: 'shopify-order-1001-tag-flagged' },
      undefined,
      f.users.sam.password,
    ),
  )
  assert.partialDeepStrictEqual(await f.show(run), {
    state: 'succeeded',
    action: 'happened',
    outside_id: orderId,
  })
})

test('read-only shopify account cannot be used for shopify.add_tag', async (t) => {
  const shop = await shopify({ write: false })
  t.after(shop.close)
  shop.tags.set(orderId, [])
  const f = await fixture(false, shopFiles(), undefined, shop.preload)
  t.after(f.close)

  refused(
    await f.call('maya', 'run.start', {
      function: 'tag_order',
      input: { order_id: orderId, tag: 'blocked-write' },
    }),
    'blocked',
  )
  assert.deepEqual(shop.tags.get(orderId), [])
})

function refundPolicyFiles() {
  const base = shopFiles()
  return {
    ...base,
    shopify_refund: {
      kind: 'function',
      name: 'shopify_refund',
      effect: 'external',
      input: {
        type: 'object',
        properties: {
          order_id: { type: 'string', minLength: 1, maxLength: 80 },
          amount_cents: { type: 'integer', minimum: 1, maximum: 1000000 },
        },
        required: ['order_id', 'amount_cents'],
      },
      steps: [{ id: 'refund', action: 'shopify.refund', connection: 'shopify_store' }],
    },
    support: {
      ...base.support,
      allows: [
        ...base.support.allows,
        { may: ['run.start'], on: ['function/shopify_refund'] },
        { may: ['shopify.refund'], on: ['connection/shopify_store'] },
      ],
    },
    // Remove unconditional tag approval and replace with conditional policies:
    // 1. Refunds over $100 (10000 cents) require BOTH finance and admins approval.
    // 2. Irreversible actions (can_undo: false) require confirmation from support (except finance).
    tag_policy: {
      kind: 'policy',
      name: 'large_refund_approval',
      applies_to: ['shopify.refund'],
      on: ['connection/shopify_store'],
      when: { input: { amount_cents: { gt: 10000 } } },
      rule: { require_approval: ['group/finance', 'group/admins'] },
    },
    confirm_irreversible: {
      kind: 'policy',
      name: 'confirm_irreversible',
      applies_to: ['shopify.refund', 'shopify.add_tag'],
      on: ['connection/shopify_store'],
      who: ['group/support'],
      except: ['group/finance'],
      when: { can_undo: false },
      rule: { require_confirmation: true },
    },
  }
}

test('policy guards enforce $100 threshold, multi-group approval, can_undo, and require_confirmation on shopify.refund', async (t) => {
  const shop = await shopify({ write: true })
  t.after(shop.close)
  shop.tags.set(orderId, [])
  shop.refunds.set(orderId, [])
  const f = await fixture(false, refundPolicyFiles(), undefined, shop.preload)
  t.after(f.close)
  await f.login('admin')

  // Reversible shopify.add_tag does NOT match `can_undo: false` -> runs immediately with zero decisions.
  const tagRun = id(
    await f.get('maya', 'run.start', {
      function: 'tag_order',
      input: { order_id: orderId, tag: 'fast-path' },
    }),
  )
  await until(
    () => f.show(tagRun),
    (r) => field(r, 'state') === 'succeeded',
  )
  assert.deepEqual(shop.tags.get(orderId), ['fast-path'])

  // $100.00 refund (10000 cents) does NOT exceed gt: 10000 -> requires confirmation only (can_undo: false), zero approvals.
  const smallPreview = await f.get('maya', 'run.preview', {
    function: 'shopify_refund',
    input: { order_id: orderId, amount_cents: 10000 },
  })
  assert.partialDeepStrictEqual(smallPreview, {
    action: 'shopify.refund',
    undo: 'none',
    approvals: [],
  })
  const smallRun = id(
    await f.get('maya', 'run.start', {
      function: 'shopify_refund',
      input: { order_id: orderId, amount_cents: 10000 },
    }),
  )
  const smallConfirm = await f.pending(smallRun, 'maya')
  assert.equal(field(field(smallConfirm, 'request'), 'kind'), 'confirmation')
  await f.decide(smallConfirm, 'maya')
  const smallDone = await until(
    () => f.show(smallRun),
    (r) => field(r, 'state') === 'succeeded',
  )
  assert.partialDeepStrictEqual(smallDone, {
    state: 'succeeded',
    action: 'happened',
    outside_id: 'gid://shopify/Refund/7001',
  })

  // $100.01 refund (10001 cents) on a second order requires confirmation + BOTH group/admins and group/finance.
  const order2 = 'gid://shopify/Order/1002'
  shop.refunds.set(order2, [])
  const largeInput = {
    function: 'shopify_refund',
    input: { order_id: order2, amount_cents: 10001 },
  }
  const largePreview = await f.get('maya', 'run.preview', largeInput)
  assert.partialDeepStrictEqual(largePreview, {
    action: 'shopify.refund',
    undo: 'none',
    approvals: ['group/admins', 'group/finance'],
  })
  const largeRun = id(await f.get('maya', 'run.start', largeInput))
  await f.decide(await f.pending(largeRun, 'maya'), 'maya')
  // First approval group (admins) is not enough on its own.
  await f.decide(await f.pending(largeRun, 'admin'), 'admin')
  assert.equal(shop.refunds.get(order2)?.length, 0)
  // Second approval group (finance) releases the refund.
  await f.decide(await f.pending(largeRun, 'sam'), 'sam')
  const largeDone = await until(
    () => f.show(largeRun),
    (r) => field(r, 'state') === 'succeeded',
  )
  assert.partialDeepStrictEqual(largeDone, {
    state: 'succeeded',
    action: 'happened',
    outside_id: 'gid://shopify/Refund/7001',
  })
  assert.equal(shop.refunds.get(order2)?.[0]?.amount, '100.01')
})

test('interrupted shopify.refund reconciles via action.lookup using embedded hydro key', async (t) => {
  const shop = await shopify({ write: true })
  t.after(shop.close)
  shop.refunds.set(orderId, [])
  const f = await fixture(false, refundPolicyFiles(), undefined, shop.preload)
  t.after(f.close)

  const run = id(
    await f.get('maya', 'run.start', {
      function: 'shopify_refund',
      input: { order_id: orderId, amount_cents: 5000 },
    }),
  )
  // Pass orderRefunds pre-read, then drop connection right after refundCreate commits.
  shop.next('pass')
  shop.next('drop_after_write')
  await f.decide(await f.pending(run, 'maya'), 'maya')
  const review = await until(
    () => f.show(run),
    (r) => field(r, 'state') === 'needs_review',
  )
  assert.partialDeepStrictEqual(review, { state: 'needs_review', action: 'unknown' })

  const looked = await f.get('sam', 'action.lookup', { run })
  assert.partialDeepStrictEqual(looked, {
    run,
    found: true,
    order_id: orderId,
    total_refunded: '50.00',
    refund_count: 1,
    matched_refund_id: 'gid://shopify/Refund/7001',
  })
  result(
    await f.call(
      'sam',
      'action.settle',
      {
        run,
        outcome: 'happened',
        outside_id: 'gid://shopify/Refund/7001',
        evidence: 'shopify-refund-7001-matched',
      },
      undefined,
      f.users.sam.password,
    ),
  )
  assert.partialDeepStrictEqual(await f.show(run), {
    state: 'succeeded',
    action: 'happened',
    outside_id: 'gid://shopify/Refund/7001',
  })
})
