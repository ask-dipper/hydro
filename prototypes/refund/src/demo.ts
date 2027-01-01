/** Tells the whole story in one go, with real processes and a real crash. */
import { createWorld } from './harness.ts'

const w = await createWorld()
const say = (text: string) => console.log(text)
const show = async (run: string) => {
  const a = await w.kernel.get(run)
  say(`   Our record: ${a.status}${a.reason ? `. ${a.reason}` : ''}`)
  say(`   The shop has paid out: ${await w.count('1042')} time(s)\n`)
}
try {
  await w.startServer({ crashAt: 'before_outcome_saved' })
  say('1. Maya asks to refund $180 on order 1042.')
  const first = await w.kernel.request('maya', 'shop_basic', { order: '1042', cents: 18_000 })
  await w.waitsFor(first, 'approval')
  await show(first)

  say('2. Sam in finance approves. The shop pays, and our server dies before saving that.')
  await w.kernel.decideApproval('sam', first, true)
  await w.crashed()
  await show(first)

  say('3. The server restarts. It cannot know what happened, so it does not guess.')
  await w.startServer()
  await w.reaches(first, 'needs_review')
  await show(first)

  say('4. Maya cancels and tries again. The new attempt is held.')
  await w.kernel.cancel('maya', first)
  const second = await w.kernel.rerun('maya', first)
  await w.waitsFor(second, 'earlier_attempt')
  await show(second)

  say('5. Sam looks in the shop, finds the refund and says so. Maya is asked if she wants a second one.')
  await w.kernel.settle('sam', first, true, 'It is on the order page')
  await w.waitsFor(second, 'repeat_decision')
  await w.kernel.answerRepeat('maya', second, false)
  await w.reaches(second, 'failed')
  say('   She says no.')
  await show(second)
} finally {
  await w.end()
}
