import assert from 'node:assert/strict'
import { fixture, id } from '../test/support/flow.ts'
import { refused } from '../test/support/headless.ts'
import { request } from '../test/support/workspace.ts'

const start = performance.now()
const f = await fixture()
try {
  console.log('Disposable workspace ready in', Math.round(performance.now() - start), 'ms')
  console.log('Readiness:', await f.get('maya', 'status'))
  console.log('Support preview:', await f.get('maya', 'run.preview', request()))
  refused(await f.call('sam', 'run.start', request()), 'forbidden')
  console.log(
    'Finance cannot start the action. Requests at test receiver:',
    f.receiver.attempts.length,
  )
  const pending = await f.get('maya', 'run.start', request(), 'demo')
  const run = id(pending)
  const item = await f.pending(run)
  console.log('Waiting for finance. Killing the server.')
  const restart = performance.now()
  await f.restart()
  console.log('Restarted in', Math.round(performance.now() - restart), 'ms')
  assert.deepEqual(await f.inbox(), [item])
  console.log('Finance sees the same request:', item)
  await f.decide(item)
  const done = await f.wait(run, 'succeeded')
  assert.deepEqual(await f.get('maya', 'run.start', request(), 'demo'), pending)
  console.log('Support sees:', done)
  const evidence = await f.get('maya', 'audit.list', { run })
  assert.ok(Array.isArray(evidence))
  console.log('Audit, oldest first:')
  console.table(evidence.reverse(), ['actor', 'operation', 'outcome', 'trace'])
  assert.equal(f.receiver.accepted.length, 1)
  assert.deepEqual(f.receiver.accepted[0]?.body, request().input)
  console.log(
    'Test receiver accepted exactly one $50 refund for order 1042, including after a retry.',
  )
} finally {
  await f.close()
}
