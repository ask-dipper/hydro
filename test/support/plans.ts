import assert from 'node:assert/strict'
import { fixture, id, field } from './flow.ts'
import { sign } from './changes.ts'
import { enroll } from './mcp.ts'
import { refused, result, success } from './headless.ts'

// These definitions are written into their own Git repository on every
// install. Nothing in the platform knows the dataset, columns or receiver.
const dataset = 'plans'
const fn = 'announce'
export const recordTools = ['record.get', 'record.history']
const operations = [...recordTools, 'run.start', 'run.show', 'run.preview', 'run.list']
const onPlans = ['dataset/plans']
const fields = { title: 'Weekend offer', discount: 15, region: 'west' }
export function plans(prompt = true) {
  const data = {
    kind: 'dataset',
    name: dataset,
    description: 'One planned announcement per record.',
    editable: true,
    grain: ['plan_id'],
    columns: {
      plan_id: { type: 'string', generated: true },
      title: { type: 'string', required: true, maxLength: 60 },
      discount: { type: 'integer', required: true, min: 0, max: 50 },
      region: { type: 'string', required: true, values: ['west', 'east'] },
      status: { type: 'string', values: ['draft', 'ready'], default: 'draft', needs_person: true },
    },
  }
  const ask = {
    id: 'delivery',
    input: {
      ask: 'Enter the test destination code.',
      from: 'person/leo',
      expires_in: '1d',
      schema: {
        type: 'object',
        properties: { destination: { type: 'string', minLength: 1, maxLength: 32 } },
        required: ['destination'],
      },
    },
  }
  const step = { id: 'deliver', action: 'test.announce', connection: 'sink' }
  const group = (name: string, people: string[], allows: { may: string[]; on: string[] }[]) => ({
    kind: 'group',
    name,
    members: people.map((p) => 'person/' + p),
    allows,
  })
  return {
    plans: data,
    admins: group('admins', ['admin'], []),
    editors: group(
      'editors',
      ['maya', 'sam'],
      [
        {
          may: [
            'record.create',
            'record.update',
            'record.search',
            'record.describe',
            'record.decide',
          ],
          on: onPlans,
        },
      ],
    ),
    readers: group('readers', ['maya', 'sam', 'leo'], [{ may: recordTools, on: onPlans }]),
    launchers: group(
      'launchers',
      ['maya'],
      [
        { may: ['run.start'], on: ['function/announce'] },
        { may: ['record.act'], on: onPlans },
        { may: ['test.announce'], on: ['connection/sink'] },
        { may: ['agent.use'], on: ['agent/helper'] },
      ],
    ),
    dispatchers: group(
      'dispatchers',
      ['leo'],
      [{ may: ['input.answer'], on: ['function/announce'] }],
    ),
    finance: group('finance', ['sam'], [{ may: ['action.settle'], on: ['connection/sink'] }]),
    helper: {
      kind: 'agent',
      name: 'helper',
      instructions: 'Only request test announcements.',
      model: 'default',
      tools: { operations, functions: [fn] },
    },
    review: {
      kind: 'policy',
      name: 'review',
      applies_to: ['test.announce'],
      on: ['connection/sink'],
      rule: { require_approval: 'group/finance' },
    },
    sink: { kind: 'connection', name: 'sink', connector: 'test', account: 'sandbox' },
    send: { kind: 'test_action', name: 'announce', overlap: ['plan_id'], remembered_seconds: 3600 },
    announce: {
      kind: 'function',
      name: fn,
      effect: 'external',
      acts_on: { dataset, where: { status: 'ready' } },
      input: {
        type: 'object',
        required: ['plan_id', 'title', 'discount', 'region'],
        properties: {
          plan_id: { type: 'string', minLength: 36, maxLength: 36 },
          title: { type: 'string', minLength: 1, maxLength: 60 },
          discount: { type: 'integer', minimum: 0, maximum: 50 },
          region: { type: 'string', minLength: 1, maxLength: 8 },
        },
      },
      steps: prompt ? [ask, step] : [step],
    },
  }
}

/**
 * The same plans with a day in the record, in the action input and in the answer. A second
 * function takes a day straight from its caller.
 */
export function datedPlans() {
  const files = plans()
  const { announce, launchers, plans: data } = files
  const [ask, step] = announce.steps
  assert.ok(ask && 'input' in ask && step)
  // A new object each time: one shared by two fields would be written as a YAML alias.
  const day = () => ({ type: 'date' })
  const schema = { type: 'object', properties: { deliver_on: day() }, required: ['deliver_on'] }
  const { required, properties } = announce.input
  return {
    ...files,
    plans: { ...data, columns: { ...data.columns, starts: { type: 'date', required: true } } },
    announce: {
      ...announce,
      input: {
        type: 'object',
        required: [...required, 'starts'],
        properties: { ...properties, starts: day() },
      },
      steps: [{ ...ask, input: { ...ask.input, schema } }, step],
    },
    launchers: {
      ...launchers,
      allows: [
        ...launchers.allows,
        { may: ['run.start'], on: ['function/remind'] },
        { may: ['test.remind'], on: ['connection/sink'] },
      ],
    },
    send_reminder: {
      kind: 'test_action',
      name: 'remind',
      overlap: ['code'],
      remembered_seconds: 3600,
    },
    remind: {
      kind: 'function',
      name: 'remind',
      effect: 'external',
      input: {
        type: 'object',
        required: ['code', 'due'],
        properties: { code: { type: 'string', minLength: 1, maxLength: 8 }, due: day() },
      },
      steps: [{ id: 'remind', action: 'test.remind', connection: 'sink' }],
    },
  }
}

export async function planning(prompt = true) {
  const files = plans(prompt)
  const f = await fixture(true, files)
  const write = { dataset, revision: f.revision }
  const create = async () =>
    id(await f.get('maya', 'record.create', { ...write, fields }), 'record')
  const edit = (record: string, base: number, fields: object) => ({
    ...write,
    edits: [{ record, base, fields }],
  })
  const mark = async (record: string, base: number) => {
    const reply = success(
      await sign(f, 'maya', 'record.decide', {
        ...write,
        record,
        base,
        fields: { status: 'ready' },
      }),
    )
    assert.partialDeepStrictEqual(reply, { result: { version: base + 1 } })
    return id(reply, 'trace')
  }
  const start = (record: string, version: number) => ({
    function: fn,
    row: { dataset, record, version },
    input: {},
  })
  return { ...f, files, create, edit, mark, start }
}

export async function exercisePlans(
  after?: (f: Awaited<ReturnType<typeof planning>>, record: string) => Promise<void>,
) {
  const startTime = performance.now()
  const f = await planning()
  try {
    const installed = Math.round(performance.now() - startTime)
    await f.login('leo')
    assert.partialDeepStrictEqual(await f.get('maya', 'status'), {
      warehouse: 'not_configured',
      worker: true,
    })
    const record = await f.create()
    const original = { dataset, record }
    const viewed = await f.get('sam', 'record.get', original)
    assert.partialDeepStrictEqual(viewed, { current: { version: 1, values: { discount: 15 } } })
    await f.get('maya', 'record.update', f.edit(record, 1, { region: 'east' }))
    const saved = await f.get(
      'sam',
      'record.update',
      f.edit(record, 1, { title: 'Reviewed offer' }),
    )
    assert.partialDeepStrictEqual(saved, { saved: [{ version: 3, merged: true }] })
    refused(await f.call('sam', 'record.update', f.edit(record, 1, { region: 'west' })), 'stale')
    const trace = await f.mark(record, 3)
    const request = f.start(record, 4)
    refused(await f.call('sam', 'record.update', f.edit(record, 3, { discount: 45 })), 'stale')
    const pin = { ...request.row, marked_by: 'person/maya', trace }
    const chosen = { plan_id: record, title: 'Reviewed offer', discount: 15, region: 'east' }
    const preview = await f.get('maya', 'run.preview', request)
    assert.partialDeepStrictEqual(preview, {
      row: pin,
      input: chosen,
      approvals: ['group/finance'],
    })
    const { outside, grant } = await enroll(f, operations, '2026', [fn])
    try {
      const start = { ...request, request_key: 'test-plan' }
      const posted = await outside.callTool('run_start', start)
      assert.ok(posted.ok, JSON.stringify(posted.value))
      const run = id(field(posted.value, 'result'))
      const form = await f.pending(run, 'leo')
      assert.partialDeepStrictEqual(form, { request: { kind: 'input' } })
      assert.equal(f.receiver.attempts.length, 0)
      await f.restart()
      const answer = { destination: 'test_sink' }
      const step = { id: id(field(form, 'request'), 'id'), answer }
      assert.deepEqual(result(await sign(f, 'leo', 'input.answer', step)), { run })
      const confirmation = await f.pending(run, 'maya')
      const body = { ...chosen, ...answer }
      assert.partialDeepStrictEqual(confirmation, {
        request: { kind: 'confirmation' },
        intent: { input: body, row: pin },
      })
      await f.decide(confirmation, 'maya')
      const review = await f.pending(run)
      assert.partialDeepStrictEqual(review, {
        request: { kind: 'approval' },
        intent: { input: body, row: pin },
      })
      assert.equal(f.receiver.attempts.length, 0)
      await f.decide(review)
      const done = await f.wait(run, 'succeeded')
      assert.partialDeepStrictEqual(done, {
        agent: 'helper',
        attempts: 1,
        intent: { row: pin, input: body },
        information: { responder: 'leo' },
      })
      const replay = await outside.callTool('run_start', start)
      assert.partialDeepStrictEqual(replay, { ok: true, value: { result: { run } } })
      const read = await outside.callTool('run_show', { run })
      assert.ok(read.ok)
      assert.deepEqual(field(read.value, 'result'), done)
      const history = await outside.callTool('record_history', original)
      assert.ok(history.ok)
      const versions = field(history.value, 'result')
      assert.ok(Array.isArray(versions))
      assert.equal(versions.length, 4)
      assert.partialDeepStrictEqual(versions[0], { version: 4, trace, decided: true })
      const audit = await f.get('maya', 'audit.list', { run })
      assert.partialDeepStrictEqual(audit, [
        { actor: 'agent/helper', operation: 'run.start', outcome: 'ok', grant_id: grant },
      ])
      assert.equal(f.receiver.attempts.length, 1)
      assert.deepEqual(
        f.receiver.accepted.map((e) => e.body),
        [body],
      )
      await after?.(f, record)
      return {
        installed_ms: installed,
        elapsed_ms: Math.round(performance.now() - startTime),
        revision: f.revision,
        record,
        version: 4,
        mark_trace: trace,
        run,
        confirmed_by: 'maya',
        approved_by: 'sam',
        destination_by: 'leo',
        accepted: f.receiver.accepted.length,
      }
    } finally {
      await outside.close()
    }
  } finally {
    await f.close()
  }
}
