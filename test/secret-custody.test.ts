import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, field, id, until } from './support/flow.ts'
import { shopify } from './support/shopify.ts'
import { workspace } from './support/workspace.ts'

const orderId = 'gid://shopify/Order/6001'

test('planted host secrets never leak into logs, audit events, errors, action.lookup, run.show, or sandboxed code', async (t) => {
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
    probe_env: {
      kind: 'function',
      name: 'probe_env',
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
          id: 'inspect',
          code: `
            const envDump = JSON.stringify(process.env);
            console.log(JSON.stringify({ leaked: envDump.includes('shpat_') ? 'yes' : 'no' }));
          `,
          output: {
            type: 'object',
            properties: { leaked: { type: 'string', minLength: 1, maxLength: 10 } },
            required: ['leaked'],
          },
        },
        { id: 'tag', action: 'shopify.add_tag', connection: 'shopify_store' },
      ],
    },
    support: {
      ...base.support,
      allows: [
        ...base.support.allows,
        { may: ['run.start'], on: ['function/probe_env'] },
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
  }
  const f = await fixture(false, files, undefined, shop.preload, {
    DIPPER_SANDBOX_MODE: 'development',
  })
  t.after(f.close)

  const secrets = [shop.account.token, f.accounts.sandbox.token]
  assert.ok(secrets.every((s) => s.length >= 16))

  // 1. Exercise connection.test (success + error path).
  const connOk = await f.get('maya', 'connection.test', { connection: 'shopify_store' })
  shop.next('error')
  const connErr = await f.call('maya', 'connection.test', { connection: 'shopify_store' })

  // 2. Exercise sandboxed code step + Shopify write + action.lookup + action.undo.
  const input = { function: 'probe_env', input: { order_id: orderId, tag: 'canary-check' } }
  const preview = await f.get('maya', 'run.preview', input)
  const run = id(await f.get('maya', 'run.start', input))
  const done = await until(
    () => f.show(run),
    (r) => field(r, 'state') === 'succeeded',
  )
  assert.partialDeepStrictEqual(done, {
    code_step: { output: { leaked: 'no' } },
  })
  const lookup = await f.get('sam', 'action.lookup', { run })
  const undone = await f.call('maya', 'action.undo', { run }, undefined, f.users.maya.password)

  // 3. Collect every persisted table, API output, error message, and server log.
  const [auditRows, actionRows, codeRows] = await Promise.all([
    f.app.pool.query('select * from audit_event'),
    f.app.pool.query('select * from action_record'),
    f.app.pool.query('select * from code_step'),
  ])
  const surfaces = JSON.stringify({
    logs: f.app.logs,
    connOk,
    connErr,
    preview,
    done,
    lookup,
    undone,
    audit: auditRows.rows,
    actions: actionRows.rows,
    codeSteps: codeRows.rows,
  })
  for (const secret of secrets) {
    assert.ok(!surfaces.includes(secret), `Planted secret leaked into surface output!`)
  }
})
