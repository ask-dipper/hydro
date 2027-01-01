// A new repository, one administrator, no connectors or model. Run with
// node scripts/from-empty.ts after pulling postgres:18.7.
import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { id, field, until } from '../test/support/flow.ts'
import { headless, refused, result, success } from '../test/support/headless.ts'
import { person } from '../test/support/workspace.ts'

const started = performance.now()
const app = await headless()
const admin = person('maya')
const cli = (args: string[], input?: string) => app.cli(admin.name, args, input)
const read = async (op: string, value: object = {}) =>
  result(await cli([...op.split('.'), '--input', JSON.stringify(value), '--effect-limit', 'read']))
const elapsed = () => Math.round(performance.now() - started)
try {
  const path = join(await realpath(app.home), 'workspace')
  const created = success(await app.host('init', path, admin.name))
  assert.partialDeepStrictEqual(created, { ok: true, definitions: 1 })
  const base = id(created, 'revision')
  assert.deepEqual(success(await app.host('validate', app.repo)), created)
  await app.start({}, undefined, undefined, { revision: base, people: [admin] })
  success(await cli(['login', admin.email, '--password-stdin'], admin.password))
  assert.partialDeepStrictEqual(await read('status'), {
    worker: true,
    workspace: base,
    warehouse: 'not_configured',
  })
  console.log('Initialized, installed, signed in and ready in', elapsed(), 'ms including Docker.')
  const dataset = 'notes'
  const table = {
    kind: 'dataset',
    name: dataset,
    editable: true,
    description: 'One row per note.',
    grain: ['id'],
    columns: {
      id: { type: 'string', generated: true },
      title: { type: 'string', required: true, maxLength: 80 },
    },
  }
  const proposed = result(
    await cli(
      ['change', 'propose', '--input', '-', '--key', 'propose'],
      JSON.stringify({ base, put: [table] }),
    ),
  )
  const change = id(proposed, 'change')
  const view = () => read('change.show', { change })
  assert.partialDeepStrictEqual(await view(), {
    base,
    state: 'draft',
    edits: [{ target: 'dataset/notes', before: null, after: table }],
  })
  const publish = [
    'change',
    'publish',
    '--input',
    JSON.stringify({ change }),
    '--key',
    'activate',
    '--password-stdin',
  ]
  const approval = await cli(publish, admin.password)
  assert.deepEqual(result(approval), { change })
  assert.match(approval.stderr, /dataset\/notes/)
  const published = await until(view, (r) => field(r, 'state') !== 'publishing')
  assert.equal(id(published, 'state'), 'published')
  const revision = id(published, 'revision')
  assert.notEqual(base, revision)
  assert.equal(await app.pinned(revision), revision)
  assert.deepEqual(await read('record.describe', { dataset }), { revision, definition: table })
  console.log('Published one editable dataset from a reviewed draft.')
  const fields = { title: 'First note' }
  const save = (rev: string) =>
    cli([
      'record',
      'create',
      '--input',
      JSON.stringify({ dataset, revision: rev, fields }),
      '--key',
      'new_note',
    ])
  refused(await save(base), 'stale')
  const receipt = result(await save(revision))
  const record = id(receipt, 'record')
  await app.stop()
  await app.start()
  assert.deepEqual(result(await save(revision)), receipt)
  const again = await read('record.get', { dataset, record })
  assert.partialDeepStrictEqual(again, {
    revision,
    current: { version: 1, values: { id: record, ...fields }, changed_by: 'person/maya' },
  })
  const records = field(await read('record.search', { dataset }), 'records')
  assert.deepEqual(records, [field(again, 'current')])
  const write = async (operation: string, input: object) =>
    cli([
      'record',
      operation,
      '--input',
      JSON.stringify({ dataset, revision, ...input }),
      '--key',
      operation,
    ])
  const replacement = 'Edited title'
  const edits = [{ record, base: 1, fields: { title: replacement } }]
  assert.partialDeepStrictEqual(result(await write('update', { edits })), {
    saved: [{ record, version: 2 }],
  })
  refused(await write('restore', { record, base: 1, from: 1 }), 'stale')
  const restore = { record, base: 2, from: 1 }
  const receipt3 = result(await write('restore', restore))
  assert.deepEqual(receipt3, { record, version: 3, merged: false, reset: [], restored_from: 1 })
  assert.deepEqual(result(await write('restore', restore)), receipt3)
  const history = await read('record.history', { dataset, record })
  assert.ok(Array.isArray(history))
  assert.equal(history.length, 3)
  assert.partialDeepStrictEqual(history, [
    { version: 3, restored_from: 1, values: fields, changed: { title: 3 } },
    { version: 2, values: { title: replacement } },
    field(again, 'current'),
  ])
  const events = await read('audit.list')
  assert.ok(Array.isArray(events))
  for (const [operation, outcome] of [
    ['change.activate', 'published'],
    ['record.create', 'stale'],
    ['record.create', 'ok'],
    ['record.get', 'ok'],
    ['record.update', 'ok'],
    ['record.restore', 'stale'],
    ['record.restore', 'ok'],
  ] as const)
    assert.ok(
      events.some(
        (e) =>
          field(e, 'operation') === operation &&
          field(e, 'outcome') === outcome &&
          field(e, 'actor') === 'person/maya',
      ),
      operation + ': ' + outcome,
    )
  assert.ok(!JSON.stringify(events).includes(fields.title))
  assert.ok(!JSON.stringify(events).includes(replacement))
  success(await cli(['logout']))
  console.log(
    'After restart: one note. Refused a stale restore. Version 3 restored version 1. Neither title in audit.',
    elapsed(),
    'ms total.',
  )
} finally {
  await app.close()
}
