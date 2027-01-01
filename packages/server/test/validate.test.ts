import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { stringify } from 'yaml'
import { workspace } from '../../../test/support/workspace.ts'

const entry = fileURLToPath(new URL('../src/index.ts', import.meta.url))
const PRIVATE = 'zz_private_value'

async function repository(t: TestContext) {
  const repo = await mkdtemp(join(tmpdir(), 'dipper-validate-'))
  t.after(() => rm(repo, { recursive: true, force: true }))
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: repo,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { PATH: process.env['PATH'], GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }).trim()
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(repo, path)), { recursive: true })
    await writeFile(join(repo, path), text)
  }
  const commit = async (files: Record<string, unknown>) => {
    for (const [name, content] of Object.entries(files))
      await write(
        `definitions/${name}.yaml`,
        typeof content === 'string' ? content : stringify(content),
      )
    git('add', '-A')
    git('commit', '-qm', 'Definitions')
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '-b', 'main')
  return { repo, git, write, commit }
}

// No database, secret or other setting: only what finds Git and Node.
function cli(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [entry, 'validate', ...args], {
    encoding: 'utf8',
    env: { PATH: process.env['PATH'] },
    timeout: 30000,
  })
  return { status, stdout, stderr }
}
function rejected(repo: string) {
  const { status, stdout, stderr } = cli(repo)
  assert.equal(status, 1, stderr)
  assert.equal(stderr, '')
  assert.ok(!stdout.includes(PRIVATE) && !stdout.includes(repo), stdout)
  const result: unknown = JSON.parse(stdout)
  return result
}

const tickets = {
  kind: 'dataset',
  name: 'tickets',
  description: 'Refunds to review.',
  editable: true,
  grain: ['ticket'],
  columns: {
    ticket: { type: 'string', generated: true },
    order: { type: 'string', required: true, maxLength: 64 },
    amount_cents: { type: 'integer', required: true, min: 1, max: 100000 },
    status: { type: 'string', values: ['open', 'approved'], default: 'open', needs_person: true },
  },
}
const reviewed = () => {
  const { refund, refund_order, ...rest } = workspace()
  return {
    ...rest,
    tickets,
    refund: { ...refund, overlap: ['ticket'] },
    refund_order: {
      acts_on: { dataset: 'tickets', where: { status: 'approved' } },
      ...refund_order,
      input: {
        ...refund_order.input,
        required: ['ticket', 'order', 'amount_cents'],
        properties: {
          ticket: { type: 'string', minLength: 1, maxLength: 64 },
          ...refund_order.input.properties,
        },
      },
    },
  }
}

test('a host checks exactly the committed definitions without settings or changes', async (t) => {
  const { repo, git, write, commit } = await repository(t)
  const files = reviewed()
  const revision = await commit(files)
  // Neither an unsaved edit nor a staged one is part of the commit.
  await write('definitions/shop.yaml', 'kind: [')
  git('add', '-A')
  await write('definitions/new.yaml', 'kind: [')
  const state = async () => ({
    files: (await readdir(repo, { recursive: true })).sort(),
    index: await readFile(join(repo, '.git/index')),
    refs: git('for-each-ref'),
  })
  const before = await state()
  const { status, stdout, stderr } = cli(repo)
  assert.equal(status, 0, stderr)
  assert.deepEqual(JSON.parse(stdout), {
    ok: true,
    revision,
    definitions: Object.keys(files).length,
  })
  assert.deepEqual(await state(), before)
})

test('each kind of mistake names its file, line and rule but no workspace value', async (t) => {
  const good = reviewed()
  const order = good.refund_order
  const cases: [change: Record<string, unknown>, problem: Record<string, unknown>][] = [
    [
      { shop: `kind: connection\nname: shop\naccount: "${PRIVATE}\n` },
      { code: 'yaml', file: 'definitions/shop.yaml', yaml: 'MISSING_CHAR' },
    ],
    [
      { shop: `kind: connection\nname: shop\naccount: a\naccount: ${PRIVATE}\n` },
      { code: 'yaml', file: 'definitions/shop.yaml', yaml: 'DUPLICATE_KEY', line: 4, column: 1 },
    ],
    [
      { shop: `kind: connection\nname: &x ${PRIVATE}\naccount: *x\n` },
      { code: 'yaml', file: 'definitions/shop.yaml', yaml: 'ALIAS' },
    ],
    [
      { shop: `# Ours\nkind: connection\nname: Bad ${PRIVATE}\n` },
      { code: 'shape', file: 'definitions/shop.yaml', line: 3 },
    ],
    [
      { shop: `kind: connection\nname: shop\nconnector: test\naccount: Bad ${PRIVATE}\n` },
      { code: 'shape', file: 'definitions/shop.yaml', line: 4 },
    ],
    [
      {
        shop: `kind: connection\nname: shop\nconnector: test\naccount: sandbox\n${PRIVATE}: 1\n`,
      },
      {
        code: 'shape',
        file: 'definitions/shop.yaml',
        line: 5,
        message: 'Unexpected property',
      },
    ],
    // Neither form of steps is chosen for the author, but the deeper match is explained.
    [
      { refund_order: { ...order, steps: [{ ...order.steps[0], action: PRIVATE }] } },
      {
        code: 'shape',
        file: 'definitions/refund_order.yaml',
        message: "Expected string to match '^test\\.[a-z][a-z0-9_]{0,62}$'",
      },
    ],
    [
      { shop: { ...good.shop, connector: PRIVATE } },
      { code: 'shape', line: 3, message: 'This matches none of the allowed forms' },
    ],
    [
      { shop: { ...good.shop, kind: PRIVATE } },
      { code: 'contract', message: 'This kind is not supported.', line: 1 },
    ],
    [
      { extra: good.shop },
      { code: 'contract', file: 'definitions/shop.yaml', other: 'definitions/extra.yaml' },
    ],
    [
      { review: { ...good.review, rule: { require_approval: 'group/' + PRIVATE } } },
      { code: 'contract', message: 'The approval group must be defined.' },
    ],
    [
      { refund: { ...good.refund, overlap: ['order'] } },
      {
        code: 'contract',
        file: 'definitions/refund_order.yaml',
        line: 1,
        message:
          'acts_on must name an editable dataset, and the test_action overlap must list only its generated grain column.',
      },
    ],
    [
      {
        refund_order: {
          ...order,
          acts_on: { dataset: 'tickets', where: { status: PRIVATE } },
        },
      },
      {
        code: 'contract',
        file: 'definitions/refund_order.yaml',
        line: 3,
        message:
          'acts_on.where must name a needs_person column and one of its values other than the default.',
      },
    ],
    [
      { refund_order: workspace().refund_order },
      {
        code: 'contract',
        file: 'definitions/refund_order.yaml',
        message:
          'Every overlap field of the test_action must be a required input of this function.',
      },
    ],
    // The calendar's own message would repeat this timezone.
    [
      {
        orders: {
          kind: 'dataset',
          name: 'orders',
          grain: ['id'],
          produced_by: 'function/load_orders',
          time: 'processed_at',
          timezone: PRIVATE,
          currency: 'USD',
          freshness: { expect_every: '26h' },
          columns: {
            id: { type: 'string' },
            processed_at: { type: 'timestamp' },
            updated_at: { type: 'timestamp' },
            cancelled_at: { type: 'timestamp' },
            channel: { type: 'string' },
            subtotal: { type: 'decimal' },
            currency: { type: 'string' },
          },
        },
        load_orders: {
          kind: 'function',
          name: 'load_orders',
          effect: 'write',
          outputs: ['dataset/orders'],
          partition: { by: 'day' },
          steps: [{ id: 'read', operation: 'shopify.orders', connection: 'store' }],
        },
        store: { kind: 'connection', name: 'store', connector: 'shopify', account: 'demo' },
      },
      {
        code: 'contract',
        file: 'definitions/orders.yaml',
        message: 'Use a timezone like America/Denver.',
      },
    ],
  ]
  for (const [change, problem] of cases) {
    const { repo, commit } = await repository(t)
    const revision = await commit({ ...good, ...change })
    assert.partialDeepStrictEqual(rejected(repo), { ok: false, revision, problem })
  }
})

test('a reference in a valid earlier file points to the malformed file', async (t) => {
  const w = workspace()
  const { repo, commit } = await repository(t)
  const bot = { kind: 'service', name: 'bot', owner: 'group/support' }
  await commit({ ...w, support: { ...w.support, members: ['service/bot'] }, z_bot: bot })
  assert.partialDeepStrictEqual(rejected(repo), {
    problem: { code: 'shape', file: 'definitions/z_bot.yaml' },
  })
  await commit({
    z_bot: { ...bot, title: 'Bot' },
    a_hide: { kind: 'policy', name: 'hide', hide: ['dataset/tickets.ticket'] },
    tickets: { ...tickets, columns: PRIVATE },
  })
  assert.partialDeepStrictEqual(rejected(repo), {
    problem: { code: 'shape', file: 'definitions/tickets.yaml' },
  })
  await commit({
    tickets,
    shop: 'kind: connection\nname: shop\nconnector: test\naccount: sandbox\na/~1: hidden\n',
  })
  assert.partialDeepStrictEqual(rejected(repo), {
    problem: { code: 'shape', file: 'definitions/shop.yaml', line: 5 },
  })
})

test('a workspace with no possible administrator fails even before checking accounts', async (t) => {
  const { repo, commit } = await repository(t)
  const { admins, ...rest } = workspace()
  await commit(rest)
  const message = 'Define group/admins and include at least one person.'
  assert.partialDeepStrictEqual(rejected(repo), { problem: { code: 'contract', message } })
  await commit({ admins: { ...admins, members: [] } })
  assert.partialDeepStrictEqual(rejected(repo), {
    problem: { code: 'contract', message, file: 'definitions/admins.yaml', line: 3 },
  })
})

test('a manual routine needs everything that installation will pin', async (t) => {
  const files = {
    ...workspace(),
    bot: { kind: 'service', name: 'bot', title: 'Refund bot', owner: 'group/support' },
    nightly: {
      kind: 'routine',
      name: 'nightly',
      function: 'refund_order',
      trigger: { manual: true },
      run_as: 'service/bot',
      overlap: 'allow',
    },
  }
  const { repo, commit } = await repository(t)
  await commit(files)
  assert.equal(cli(repo).status, 0)
  for (const change of [
    { nightly: { ...files.nightly, function: PRIVATE } },
    { nightly: { ...files.nightly, run_as: 'service/' + PRIVATE } },
    { nightly: files.nightly, shop: { ...files.shop, connector: 'shopify' } },
  ]) {
    const revision = await commit({ ...files, ...change })
    assert.partialDeepStrictEqual(rejected(repo), {
      ok: false,
      revision,
      problem: {
        code: 'contract',
        file: 'definitions/nightly.yaml',
        message:
          'A manual routine needs a defined external function, a test connection for its action, and a defined service in run_as.',
      },
    })
  }
})

test('a repository that cannot be read fails without Git output or its path', async (t) => {
  const { repo, write, commit } = await repository(t)
  const unreadable = { ok: false, revision: null, problem: { code: 'repository' } }
  assert.partialDeepStrictEqual(rejected(join(repo, 'missing')), unreadable)
  assert.partialDeepStrictEqual(rejected(repo), unreadable)
  await write(`definitions/${PRIVATE}.txt`, PRIVATE)
  const revision = await commit(workspace())
  assert.partialDeepStrictEqual(rejected(repo), {
    ok: false,
    revision,
    problem: { code: 'repository' },
  })
  for (const args of [[], [repo, 'extra']]) assert.equal(cli(...args).status, 2)
})
