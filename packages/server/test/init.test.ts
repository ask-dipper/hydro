import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { init } from '../src/init.ts'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const entry = join(root, 'packages/server/src/index.ts')
const PRIVATE = 'zz_private_value'
const PATH = process.env['PATH'] ?? ''

async function scratch(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'dipper-init-')))
  t.after(() => rm(home, { recursive: true, force: true }))
  return home
}
const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    [
      '-c',
      'maintenance.auto=false',
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      ...args,
    ],
    {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    },
  ).trim()

function serve(args: string[], env: NodeJS.ProcessEnv = {}) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [entry, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH, ...env },
    timeout: 30000,
  })
  return { status, stdout, stderr }
}
function refused(directory: string, admin = 'maya', env?: NodeJS.ProcessEnv): string {
  const { status, stdout, stderr } = serve(['init', directory, admin], env)
  assert.equal(status, 1, stderr)
  assert.equal(stderr, '')
  assert.ok(!stdout.includes(PRIVATE) && !stdout.includes(root), stdout)
  const result: unknown = JSON.parse(stdout)
  assert.partialDeepStrictEqual(result, { ok: false, revision: null })
  return stdout
}
// The same check without a process for each case.
async function reason(directory: string, admin = 'maya') {
  const result = await init(directory, admin)
  assert.ok(!result.ok && result.revision === null)
  const { message } = result.problem
  assert.ok(!message.includes(PRIVATE) && !message.includes(root), message)
  return message
}
// Every path with its contents, so that any write shows up.
async function contents(directory: string) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true })
  const found = entries.map(async (e) => {
    const path = join(e.parentPath, e.name)
    return [path, e.isFile() ? await readFile(path, 'base64') : ''] as const
  })
  return new Map((await Promise.all(found)).toSorted(([a], [b]) => (a < b ? -1 : 1)))
}

test('pnpm creates one private commit that validates, then refuses to touch it again', async (t) => {
  const home = await scratch(t)
  const repo = join(home, "new workspace's $HOME")
  const run = () =>
    spawnSync('pnpm', ['--silent', 'serve', 'init', repo, 'maya_chen'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 60000,
    })
  const { status, stdout, stderr } = run()
  assert.equal(status, 0, stderr)
  const revision = git(repo, 'rev-parse', 'HEAD')
  assert.deepEqual(JSON.parse(stdout), { ok: true, revision, definitions: 1 })
  assert.equal(serve(['validate', repo]).stdout, stdout)

  assert.equal((await stat(repo)).mode & 0o777, 0o700)
  assert.equal(git(repo, 'rev-list', '--all', '--count'), '1')
  assert.equal(git(repo, 'ls-tree', '-r', '--name-only', 'HEAD'), 'definitions/group/admins.yaml')
  assert.deepEqual(parse(git(repo, 'show', 'HEAD:definitions/group/admins.yaml')), {
    kind: 'group',
    name: 'admins',
    members: ['person/maya_chen'],
    allows: [],
  })
  assert.equal(git(repo, 'status', '--porcelain'), '')
  assert.equal(git(repo, 'symbolic-ref', 'HEAD'), 'refs/heads/main')
  assert.deepEqual(await readdir(home), ["new workspace's $HOME"])

  const before = await contents(home)
  const again = run()
  assert.equal(again.status, 1)
  assert.match(again.stdout, /already exists/)
  assert.deepEqual(await contents(home), before)
})

test('surrounding repositories and personal Git settings have no effect', async (t) => {
  const home = await scratch(t)
  const outer = join(home, 'outer')
  const hooks = join(home, 'template/hooks')
  await mkdir(outer, { mode: 0o700 })
  await mkdir(hooks, { recursive: true })
  git(outer, 'init', '-q', '-b', 'main')
  git(outer, 'commit', '-q', '--allow-empty', '-m', 'Ours')
  for (const hook of ['pre-commit', 'post-commit', 'reference-transaction'])
    await writeFile(join(hooks, hook), `#!/bin/sh\ntouch '${home}/ran'\nexit 1\n`, { mode: 0o755 })
  const config = `[init]\n\ttemplateDir = ${home}/template\n\tdefaultObjectFormat = sha256\n[core]\n\thooksPath = ${hooks}\n[commit]\n\tgpgSign = true\n`
  await writeFile(join(home, '.gitconfig'), config)
  const before = await contents(home)
  const repo = join(outer, 'workspace')
  const { status, stderr } = serve(['init', repo, 'maya'], {
    HOME: home,
    GIT_DIR: join(outer, '.git'),
    GIT_WORK_TREE: outer,
    GIT_INDEX_FILE: join(outer, '.git/index'),
    GIT_OBJECT_DIRECTORY: join(outer, '.git/objects'),
    GIT_TEMPLATE_DIR: join(home, 'template'),
    GIT_CONFIG_GLOBAL: join(home, '.gitconfig'),
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.hooksPath',
    GIT_CONFIG_VALUE_0: hooks,
    GIT_AUTHOR_NAME: PRIVATE,
  })
  assert.equal(status, 0, stderr)
  assert.equal(git(repo, 'show', '-s', '--format=%an <%ae>'), 'Dipper <dipper@dipper.invalid>')
  assert.ok(!(await readdir(join(repo, '.git'))).includes('hooks'))
  const after = await contents(home)
  for (const path of after.keys())
    if (path === repo || path.startsWith(repo + '/')) after.delete(path)
  assert.deepEqual(after, before)
})

test('an unsuitable name or destination is refused before anything is written', async (t) => {
  const home = await scratch(t)
  const at = (...path: string[]) => join(home, ...path)
  await mkdir(at('empty'))
  await mkdir(at('shared/inside'), { recursive: true })
  await chmod(at('shared'), 0o777)
  await writeFile(at('file'), PRIVATE)
  await symlink(at('nowhere'), at('dangling'))
  git(home, 'init', '-q', '--bare', at('bare.git'))
  for (const path of ['bare.git', 'bare.git/refs']) await chmod(at(path), 0o700)
  await symlink(home, at('shared/alias'))
  const before = await contents(home)

  for (const name of ['Maya', 'person/maya', 'maya chen', PRIVATE + '!', 'maya\n', 'm'.repeat(64)])
    assert.match(await reason(at('new'), name), /lowercase snake_case/)
  for (const path of ['empty', 'file', 'dangling'])
    assert.match(await reason(at(path)), /already exists/)
  for (const path of [`${PRIVATE}/new`, 'file/new'])
    assert.match(await reason(at(path)), /parent of DIRECTORY must be an existing directory/)
  for (const path of ['shared/new', 'shared/inside/new'])
    assert.match(await reason(at(path)), /only you can write to/)
  assert.match(await reason(at('bare.git/refs/new')), /internal files of a Git repository/)
  assert.match(await reason('.state/' + PRIVATE), /absolute path/)
  assert.match(await reason(at('.git')), /direct path/)
  assert.match(await reason(at('.git') + '/.'), /direct path/)
  assert.match(await reason(at('shared/alias/new')), /physical path/)
  assert.match(await reason(at('file') + '/../new'), /direct path/)
  for (const args of [[], [at('new')], [at('new'), 'maya', 'extra']]) {
    const { status, stdout, stderr } = serve(['init', ...args])
    assert.equal(status, 2)
    assert.equal(stdout, '')
    assert.match(stderr, /init DIRECTORY ADMIN_NAME/)
  }
  assert.deepEqual(await contents(home), before)
})

test('concurrent creators never share or overwrite a repository', async (t) => {
  const home = await scratch(t)
  const path = join(home, 'contested')
  const names = ['kim', 'chris']
  const results = await Promise.all(names.map((name) => init(path, name)))
  assert.equal(results.filter((r) => r.ok).length, 1)
  const loser = results.find((r) => !r.ok)
  assert.ok(loser)
  assert.match(loser.problem.message, /already exists/)
  const saved: unknown = parse(git(path, 'show', 'HEAD:definitions/group/admins.yaml'))
  assert.partialDeepStrictEqual(saved, {
    members: ['person/' + names[results.findIndex((r) => r.ok)]],
  })
  assert.equal(git(path, 'rev-list', '--all', '--count'), '1')
  assert.equal(git(path, 'status', '--porcelain'), '')
})

test('a failure partway keeps the directory and hides Git output', async (t) => {
  const home = await scratch(t)
  const bin = join(home, 'bin')
  await mkdir(bin)
  const fake = `#!/bin/sh
case "$*" in *' commit '*) echo "fatal: ${PRIVATE} $PWD" >&2; exit 128;; esac
PATH='${PATH}' exec git "$@"
`
  await writeFile(join(bin, 'git'), fake, { mode: 0o755 })
  const repo = join(home, 'new')
  assert.match(refused(repo, 'maya', { PATH: bin }), /incomplete workspace/)
  assert.deepEqual((await readdir(repo)).sort(), ['.git', 'definitions'])
  const before = await contents(repo)
  assert.match(refused(repo), /already exists/)
  assert.deepEqual(await contents(repo), before)
})
