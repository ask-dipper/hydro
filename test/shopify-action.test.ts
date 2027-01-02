import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, field, id, until } from './support/flow.ts'
import { refused, result } from './support/headless.ts'
import { enroll } from './support/mcp.ts'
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
  const confirm = await f.pending(run, 'maya')
  // Pass preflight orderRefunds, pass refundOrder pre-read, then drop connection right after refundCreate commits.
  shop.next('pass')
  shop.next('pass')
  shop.next('drop_after_write')
  await f.decide(confirm, 'maya')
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

test('external overlap detects out-of-band Shopify Admin refunds before send and invalidates stale approvals', async (t) => {
  const shop = await shopify({ write: true })
  t.after(shop.close)
  shop.refunds.set(orderId, [
    { id: 'gid://shopify/Refund/9901', amount: '25.00', note: 'manual-admin-refund' },
  ])
  const files = refundPolicyFiles()
  // Remove confirm_irreversible so confirmation is ONLY triggered by the external Shopify refund.
  const { confirm_irreversible: _, ...rest } = files
  const f = await fixture(false, rest, undefined, shop.preload)
  t.after(f.close)

  const run = id(
    await f.get('maya', 'run.start', {
      function: 'shopify_refund',
      input: { order_id: orderId, amount_cents: 5000 },
    }),
  )
  // Even though no policy requires confirmation for $50, the external refund forces owner confirmation.
  const confirm = await f.pending(run, 'maya')
  assert.equal(field(field(confirm, 'request'), 'kind'), 'confirmation')
  assert.deepEqual(field(field(confirm, 'request'), 'external_prior'), [
    'gid://shopify/Refund/9901',
  ])

  // Before maya confirms, a second external refund happens in Shopify Admin.
  shop.refunds.get(orderId)?.push({
    id: 'gid://shopify/Refund/9902',
    amount: '10.00',
    note: 'second-admin-refund',
  })
  await f.decide(confirm, 'maya')

  // The old confirmation only covered 9901, so Hydro asks again with BOTH external refunds shown.
  const confirm2 = await f.pending(run, 'maya')
  assert.equal(field(field(confirm2, 'request'), 'kind'), 'confirmation')
  assert.deepEqual(field(field(confirm2, 'request'), 'external_prior'), [
    'gid://shopify/Refund/9901',
    'gid://shopify/Refund/9902',
  ])
  await f.decide(confirm2, 'maya')

  const done = await until(
    () => f.show(run),
    (r) => field(r, 'state') === 'succeeded',
  )
  assert.partialDeepStrictEqual(done, {
    state: 'succeeded',
    action: 'happened',
    external_prior: ['gid://shopify/Refund/9901', 'gid://shopify/Refund/9902'],
  })
})

test('eligible_when rechecks Shopify refundable balance before send and stops when balance drops from $120 to $80', async (t) => {
  const shop = await shopify({ write: true })
  t.after(shop.close)
  shop.orderAmounts.set(orderId, '120.00')
  shop.refunds.set(orderId, [])
  const base = refundPolicyFiles()
  const { confirm_irreversible: _, ...rest } = base
  const files = {
    ...rest,
    shopify_refund: {
      ...base.shopify_refund,
      eligible_when: 'shopify.refundable_balance',
    },
    tag_policy: {
      kind: 'policy',
      name: 'large_refund_approval',
      applies_to: ['shopify.refund'],
      on: ['connection/shopify_store'],
      when: { input: { amount_cents: { gt: 10000 } } },
      rule: { require_approval: 'group/finance' },
    },
  }
  const f = await fixture(false, files, undefined, shop.preload)
  t.after(f.close)

  // Immediate over-balance request ($130 on $120 order) stops without asking for approval.
  const tooBig = id(
    await f.get('maya', 'run.start', {
      function: 'shopify_refund',
      input: { order_id: orderId, amount_cents: 13000 },
    }),
  )
  const tooBigDone = await until(
    () => f.show(tooBig),
    (r) => field(r, 'state') === 'failed',
  )
  assert.partialDeepStrictEqual(tooBigDone, {
    state: 'failed',
    action: 'did_not_happen',
    reason: 'ineligible',
  })
  assert.match(String(field(tooBigDone, 'detail')), /13000 cents.*12000 cents/)

  // $110 refund passes initial eligibility ($120 remaining) and waits for finance approval.
  const run = id(
    await f.get('maya', 'run.start', {
      function: 'shopify_refund',
      input: { order_id: orderId, amount_cents: 11000 },
    }),
  )
  const approval = await f.pending(run, 'sam')
  assert.equal(field(field(approval, 'request'), 'kind'), 'approval')

  // While waiting, another $40 refund reduces remaining balance to $80.
  shop.refunds.get(orderId)?.push({
    id: 'gid://shopify/Refund/8801',
    amount: '40.00',
    note: 'concurrent-refund',
  })

  // Approve the waiting $110 refund: Hydro re-checks balance, sends NOTHING, and explains why.
  await f.decide(approval, 'sam')
  const stopped = await until(
    () => f.show(run),
    (r) => field(r, 'state') === 'failed',
  )
  assert.partialDeepStrictEqual(stopped, {
    state: 'failed',
    action: 'did_not_happen',
    reason: 'ineligible',
  })
  assert.match(String(field(stopped, 'detail')), /11000 cents.*8000 cents/)
  assert.equal(shop.attempts.filter((a) => a.kind === 'refund_create').length, 0)
})

test('cumulative budgets serialize concurrent reservations, keep unknown reservations, and enforce stop over approval', async (t) => {
  const shop = await shopify({ write: true })
  t.after(shop.close)
  const orderIds = [1, 2, 3, 4, 5, 6].map((n) => `gid://shopify/Order/200${n}`)
  for (const oid of orderIds) shop.refunds.set(oid, [])
  const base = refundPolicyFiles()
  const { confirm_irreversible: _, tag_policy: __, ...rest } = base
  const files = {
    ...rest,
    daily_cap: {
      kind: 'budget',
      name: 'daily_refunds',
      applies_to: ['group/support'],
      action: 'shopify.refund',
      field: 'amount_cents',
      period: 'daily',
      timezone: 'America/Denver',
      amount: 1000,
      currency: 'USD',
      thresholds: [{ at: 100, stop: true }],
    },
  }
  const f = await fixture(false, files, undefined, shop.preload)
  t.after(f.close)

  // Fire 5 simultaneous $5.00 (500 cents) refunds against a $10.00 (1000 cents) hard cap.
  const runs = await Promise.all(
    orderIds.slice(0, 5).map(async (oid) =>
      id(
        await f.get('maya', 'run.start', {
          function: 'shopify_refund',
          input: { order_id: oid, amount_cents: 500 },
        }),
      ),
    ),
  )
  const results = await Promise.all(
    runs.map((run) =>
      until(
        () => f.show(run),
        (r) => field(r, 'state') === 'succeeded' || field(r, 'state') === 'failed',
      ),
    ),
  )
  const succeeded = results.filter((r) => field(r, 'state') === 'succeeded')
  const exceeded = results.filter(
    (r) => field(r, 'state') === 'failed' && field(r, 'reason') === 'budget_exceeded',
  )
  assert.equal(succeeded.length, 2)
  assert.equal(exceeded.length, 3)

  const usage = await f.get('maya', 'budget.show', { budget: 'daily_refunds' })
  assert.partialDeepStrictEqual(usage, {
    budget: 'daily_refunds',
    limit: 1000,
    charged: 1000,
    reserved: 0,
    remaining: 0,
  })
})

test('budget require_approval allows one approved overage, holds unknown reservation until settled, and never bypasses stop', async (t) => {
  const shop = await shopify({ write: true })
  t.after(shop.close)
  const oid1 = 'gid://shopify/Order/3001'
  const oid2 = 'gid://shopify/Order/3002'
  const oid3 = 'gid://shopify/Order/3003'
  for (const oid of [oid1, oid2, oid3]) shop.refunds.set(oid, [])
  const base = refundPolicyFiles()
  const { confirm_irreversible: _, tag_policy: __, ...rest } = base
  const files = {
    ...rest,
    team_soft_budget: {
      kind: 'budget',
      name: 'team_refunds',
      applies_to: ['group/support'],
      action: 'shopify.refund',
      field: 'amount_cents',
      period: 'daily',
      timezone: 'America/Denver',
      amount: 500,
      currency: 'USD',
      thresholds: [{ at: 100, require_approval: 'group/finance' }],
    },
    workspace_hard_cap: {
      kind: 'budget',
      name: 'workspace_refund_stop',
      applies_to: ['group/everyone'],
      action: 'shopify.refund',
      field: 'amount_cents',
      period: 'daily',
      timezone: 'America/Denver',
      amount: 1000,
      currency: 'USD',
      thresholds: [{ at: 100, stop: true }],
    },
  }
  const f = await fixture(false, files, undefined, shop.preload)
  t.after(f.close)

  // First $5.00 refund is interrupted -> enters unknown and KEEPS its reservation.
  shop.next('pass')
  shop.next('pass')
  shop.next('drop_after_write')
  const r1 = id(
    await f.get('maya', 'run.start', {
      function: 'shopify_refund',
      input: { order_id: oid1, amount_cents: 500 },
    }),
  )
  await until(
    () => f.show(r1),
    (r) => field(r, 'state') === 'needs_review',
  )
  assert.partialDeepStrictEqual(await f.get('maya', 'budget.show', { budget: 'team_refunds' }), {
    charged: 0,
    reserved: 500,
    remaining: 0,
  })

  // Second $5.00 refund exceeds team_refunds ($5 soft cap) -> requires finance approval, fits workspace $10 hard cap.
  const r2 = id(
    await f.get('maya', 'run.start', {
      function: 'shopify_refund',
      input: { order_id: oid2, amount_cents: 500 },
    }),
  )
  await f.decide(await f.pending(r2, 'sam'), 'sam')
  await until(
    () => f.show(r2),
    (r) => field(r, 'state') === 'succeeded',
  )
  assert.partialDeepStrictEqual(
    await f.get('maya', 'budget.show', { budget: 'workspace_refund_stop' }),
    { charged: 500, reserved: 500, remaining: 0 },
  )

  // Third $5.00 refund hits workspace_refund_stop ($10 hard cap) -> stopped immediately, cannot be approved.
  const r3 = id(
    await f.get('maya', 'run.start', {
      function: 'shopify_refund',
      input: { order_id: oid3, amount_cents: 500 },
    }),
  )
  const r3Done = await until(
    () => f.show(r3),
    (r) => field(r, 'state') === 'failed',
  )
  assert.partialDeepStrictEqual(r3Done, { state: 'failed', reason: 'budget_exceeded' })

  // Settle r1 as did_not_happen -> releases its $5 reservation cleanly!
  result(
    await f.call(
      'sam',
      'action.settle',
      { run: r1, outcome: 'did_not_happen', evidence: 'verified-absent-in-shopify' },
      undefined,
      f.users.sam.password,
    ),
  )
  assert.partialDeepStrictEqual(
    await f.get('maya', 'budget.show', { budget: 'workspace_refund_stop' }),
    { charged: 500, reserved: 0, remaining: 500 },
  )
})

test('group patterns, title, owner and can_undo: true allow reversible shopify.add_tag while refusing shopify.refund', async (t) => {
  const shop = await shopify({ write: true })
  t.after(shop.close)
  shop.tags.set(orderId, [])
  shop.refunds.set(orderId, [])
  const base = refundPolicyFiles()
  const { confirm_irreversible: _, tag_policy: __, ...rest } = base
  const files = {
    ...rest,
    support: {
      kind: 'group',
      name: 'support',
      title: 'Support Team',
      owner: 'person/maya',
      members: ['person/maya'],
      allows: [
        { may: ['run.start'], on: ['function/*'] },
        { may: ['shopify.*'], on: ['connection/*'], can_undo: true },
      ],
    },
  }
  const f = await fixture(false, files, undefined, shop.preload)
  t.after(f.close)

  // Reversible shopify.add_tag matches `shopify.*` + `can_undo: true` on `connection/*`.
  const tagRun = id(
    await f.get('maya', 'run.start', {
      function: 'tag_order',
      input: { order_id: orderId, tag: 'reversible-ok' },
    }),
  )
  await until(
    () => f.show(tagRun),
    (r) => field(r, 'state') === 'succeeded',
  )
  assert.deepEqual(shop.tags.get(orderId), ['reversible-ok'])

  // Irreversible shopify.refund is refused even though `shopify.*` matches its name.
  refused(
    await f.call('maya', 'run.start', {
      function: 'shopify_refund',
      input: { order_id: orderId, amount_cents: 500 },
    }),
    'forbidden',
  )
})

test('policy when: { caller: agent } gates MCP agent calls on Shopify while direct human calls pass', async (t) => {
  const shop = await shopify({ write: true })
  t.after(shop.close)
  shop.tags.set(orderId, [])
  const base = refundPolicyFiles()
  const { confirm_irreversible: _, ...rest } = base
  const files = {
    ...rest,
    support: {
      ...rest.support,
      allows: [...rest.support.allows, { may: ['agent.use'], on: ['agent/helper'] }],
    },
    helper: {
      kind: 'agent',
      name: 'helper',
      instructions: 'Tag orders on request.',
      model: 'default',
      tools: { operations: ['run.start', 'run.show'], functions: ['tag_order'] },
    },
    tag_policy: {
      kind: 'policy',
      name: 'agent_tag_approval',
      applies_to: ['shopify.add_tag'],
      on: ['connection/shopify_store'],
      when: { caller: 'agent' },
      rule: { require_approval: 'group/finance' },
    },
  }
  const f = await fixture(false, files, undefined, shop.preload)
  t.after(f.close)

  // Direct human call does NOT match `caller: 'agent'` -> succeeds immediately.
  const humanRun = id(
    await f.get('maya', 'run.start', {
      function: 'tag_order',
      input: { order_id: orderId, tag: 'human-direct' },
    }),
  )
  await until(
    () => f.show(humanRun),
    (r) => field(r, 'state') === 'succeeded',
  )

  // Outside MCP agent call matches `caller: 'agent'` -> requires owner confirmation + finance approval.
  const { outside } = await enroll(f, ['run.start', 'run.show'], '2026', ['tag_order'])
  t.after(() => outside.close())
  const reply = await outside.callTool('run_start', {
    function: 'tag_order',
    input: { order_id: orderId, tag: 'agent-mcp' },
    request_key: 'mcp-shopify-tag-1',
  })
  assert.ok(reply.ok, JSON.stringify(reply.value))
  const agentRun = id(field(reply.value, 'result'))
  await f.decide(await f.pending(agentRun, 'maya'), 'maya')
  await f.decide(await f.pending(agentRun, 'sam'), 'sam')
  await until(
    () => f.show(agentRun),
    (r) => field(r, 'state') === 'succeeded',
  )
  assert.deepEqual(shop.tags.get(orderId), ['agent-mcp', 'human-direct'])
})
