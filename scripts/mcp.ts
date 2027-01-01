// A device-capable outside client. The bearer never leaves its side of the example.
import assert from 'node:assert/strict'
import { field, fixture, id } from '../test/support/flow.ts'
import { enroll, mcpWorkspace } from '../test/support/mcp.ts'
import { sign } from '../test/support/changes.ts'
import { result } from '../test/support/headless.ts'
import { request } from '../test/support/workspace.ts'

const f = await fixture(true, mcpWorkspace())
try {
  console.log('Disposable workspace:', f.app.url)
  const { outside, grant, assertPrivate } = await enroll(f)
  try {
    console.log('Maya authorized the outside client using her CLI:', grant)
    const list = await outside.listTools()
    console.log('Available tools:', list.map((t) => t.name).join(', '))
    assert.ok(!list.some((t) => t.name === 'approval_decide'))
    const args = { ...request(5000, 'mcp-1042'), request_key: 'outside-demo' }
    const invoke = async () => {
      const reply = await outside.callTool('run_start', args)
      assert.equal(reply.ok, true)
      return id(field(reply.value, 'result'))
    }
    const run = await invoke()
    console.log('Requested through MCP:', run)
    const item = await f.pending(run, 'maya')
    console.log('Waiting for Maya. Restarting before confirmation.')
    await f.restart()
    assert.equal(await invoke(), run)
    assert.deepEqual(await f.inbox('maya'), [item])
    assert.equal(f.receiver.attempts.length, 0)
    await f.decide(item, 'maya')
    console.log('Confirmed through the CLI. Finance sees:', await f.pending(run))
    await f.decide(await f.pending(run))
    await f.wait(run, 'succeeded')
    assert.deepEqual(
      f.receiver.accepted.map((event) => event.body),
      [args.input],
    )
    const checked = await outside.callTool('run_show', { run })
    assert.equal(checked.ok, true)
    assert.partialDeepStrictEqual(checked.value, {
      result: { action: 'happened', owner: 'maya', agent: 'helper' },
    })
    console.log(
      'One acceptance at the test shop. Outside client sees:',
      field(checked.value, 'result'),
    )
    assert.deepEqual(result(await sign(f, 'maya', 'grant.revoke', { grant })), { grant })
    await assert.rejects(outside.listTools())
    assert.deepEqual(await f.get('maya', 'whoami'), { person: 'maya' })
    await assertPrivate()
    console.log('Grant revoked. MCP refused. Maya is still signed in.')
  } finally {
    await outside.close()
  }
} finally {
  await f.close()
}
