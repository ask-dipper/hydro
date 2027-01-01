import assert from 'node:assert/strict'
import { test } from 'node:test'
import { headless, refused, result, success } from './support/headless.ts'
import { person, request, workspace } from './support/workspace.ts'

test('the actual CLI previews a governed action without sending it or exposing the payload in history', async (t) => {
  const app = await headless()
  t.after(() => app.close())
  const admin = person('admin'),
    maya = person('maya'),
    sam = person('sam')
  const revision = await app.install(workspace(), [admin, maya, sam])
  assert.equal(await app.pinned(revision), revision)
  await app.start()
  const login = ['login', maya.email, '--password-stdin']
  refused(await app.cli('maya', login, 'wrong-password'), 'sign_in')
  assert.deepEqual(success(await app.cli('maya', login, maya.password)), {
    ok: true,
    person: 'maya',
  })
  assert.deepEqual(result(await app.cli('maya', ['whoami'])), { person: 'maya' })
  success(await app.cli('sam', ['login', sam.email, '--password-stdin'], sam.password))
  const preview = (who: string, input: unknown) =>
    app.cli(who, ['run', 'preview', '--input', '-'], JSON.stringify(input))
  const sample = request(5000, 'sensitive-order')
  assert.deepEqual(result(await preview('maya', sample)), {
    action: 'test.refund',
    target: 'function/refund_order',
    connection: 'connection/shop',
    account: 'sandbox',
    input: sample.input,
    effect: 'external',
    undo: 'none',
    approvals: ['group/finance'],
    delivery: 'unknown',
    revision,
  })
  for (const invalid of [
    request(0),
    request(1.5),
    request(100001),
    { ...sample, actor: 'admin' },
    { ...sample, input: { ...sample.input, account: 'other' } },
  ])
    refused(await preview('maya', invalid), 'invalid_input')
  refused(await preview('sam', sample), 'forbidden')
  const { rows } = await app.pool.query(
    "select actor,outcome from audit_event where operation='run.preview' order by id",
  )
  assert.deepEqual(rows, [
    { actor: 'person/maya', outcome: 'ok' },
    ...Array.from({ length: 5 }, () => ({ actor: 'person/maya', outcome: 'invalid_input' })),
    { actor: 'person/sam', outcome: 'forbidden' },
  ])

  const events = await app.pool.query('select * from audit_event')
  for (const value of ['sensitive-order', maya.email, maya.password, sam.password])
    assert.ok(!(app.logs + JSON.stringify(events.rows)).includes(value))
  assert.match(app.logs, /"outcome":"forbidden"/)
  await assert.rejects(app.pool.query("update audit_event set outcome='ok'"), /append-only/)
  success(await app.cli('maya', ['logout']))
  refused(await app.cli('maya', ['whoami']), 'sign_in')
})
