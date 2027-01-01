// Two terminals using the public CLI. Only the provider and the receiving
// shop are scripted. No key or outside service is needed for this demo.
import assert from 'node:assert/strict'
import { chat, events, list, submit, tool } from '../test/support/chat.ts'
import { field, id, until } from '../test/support/flow.ts'
import { request } from '../test/support/workspace.ts'

const f = await chat()
try {
  const { model, app } = f
  console.log('Disposable workspace:', app.url)
  console.log('The provider and shop are local fixtures. No real order or payment.')
  model.next({ ...submit(9000), text: 'Preparing the $90 request.', hold: true })
  const chatAsMaya = (...args: string[]) => app.cli('maya', ['chat', ...args])
  const first = chatAsMaya('--message', 'Request $90 on order 1042.')
  const rooms = await until(
    () => f.get('maya', 'conversation.list'),
    (items) => Array.isArray(items) && items.length === 1,
  )
  assert.ok(Array.isArray(rooms))
  const conversation = id(rooms[0], 'conversation')
  const turn = id(rooms[0], 'turn')
  console.log('Conversation:', conversation)
  const partial = await f.streaming(conversation)
  console.log('Live reply:', JSON.stringify(field(partial, 'partial')))
  model.next({
    text: 'Checking the corrected amount.',
    calls: [tool('run_preview', request(4000), 'preview')],
  })
  model.next(submit(4000))
  const resume = ['--conversation', conversation]
  const correction = [...resume, '--message', 'Correction: only $40 please.', '--key', 'forty']
  const reply = events(await chatAsMaya(...correction))
  model.release()
  assert.partialDeepStrictEqual(events(await first).at(-1), { state: 'waiting' })
  assert.partialDeepStrictEqual(reply.at(-1), { turn, state: 'waiting' })
  const [run] = list(reply.at(-1), 'waiting')
  assert.ok(typeof run === 'string')
  const pending = await f.pending(run, 'maya')
  assert.partialDeepStrictEqual(pending, { intent: request(4000) })
  console.log('Maya sees confirmation for:', field(pending, 'intent'))
  console.log('The ticket is guidance, not approval:', field(pending, 'context'))
  await f.decide(pending, 'maya')
  const review = await f.pending(run)
  console.log('Killing the server while finance reviews. No refund sent.')
  assert.deepEqual(f.receiver.attempts, [])
  await f.restart()
  assert.deepEqual(await f.inbox(), [review])
  const repeated = events(await chatAsMaya(...correction))
  assert.deepEqual(list(repeated.at(-1), 'waiting'), [run])
  console.log('Retried the correction. Finance still sees one request:', field(review, 'intent'))
  model.next({ text: 'Checking the result.', calls: [tool('run_show', { run }, 'status')] })
  model.next({ text: 'The shop accepted $40 for order 1042.' })
  await f.decide(review)
  const final = events(await chatAsMaya(...resume, '--follow'))
  assert.partialDeepStrictEqual(final.at(-1), { state: 'answered' })
  assert.deepEqual(
    f.receiver.accepted.map((r) => r.body),
    [request(4000).input],
  )
  assert.ok(JSON.stringify(model.requests.at(-1)).includes('happened'))
  console.log('Resumed after approval:')
  for (const event of final)
    if (field(event, 'type') === 'event') console.log(JSON.stringify(event))
  const trace = await f.get('maya', 'turn.trace', { turn })
  console.log('Turn trace:', JSON.stringify(list(trace, 'tools')))
  console.log('One $40 acceptance at the test shop. The $90 request never ran.')
} finally {
  await f.close()
}
