import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { stringify } from 'yaml'
import { workspace } from '../../../test/support/workspace.ts'
import { commitVersion, load } from '../src/version.ts'

const publication = {
  change: '0c2f4d5e-1111-4222-8333-444455556666',
  person: 'maya',
  at: new Date('2026-03-04T05:06:07.890Z'),
}
const SHOP = `# Money moves here.
kind: connection
name: shop
connector: test # Not live yet.
account:   sandbox
`

async function repository(t: TestContext, files: Record<string, string> = {}, format = 'sha1') {
  const repo = await mkdtemp(join(tmpdir(), 'dipper-version-'))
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
  const { shop, ...others } = workspace()
  git('init', '-q', '-b', 'main', '--object-format=' + format)
  for (const [file, definition] of Object.entries(others))
    await write(`definitions/${file}.yaml`, stringify(definition))
  await write(`definitions/links/${shop.name}.yml`, SHOP)
  await write('README.md', 'Ours\n')
  for (const [path, text] of Object.entries(files)) await write(path, text)
  git('add', '-A')
  git('commit', '-qm', 'First workspace')
  return { repo, git, write, base: git('rev-parse', 'HEAD') }
}
const next = (account = 'live') => {
  const all = workspace()
  return Object.values({ ...all, shop: { ...all.shop, account } })
}
const byName = (definitions: { kind: string; name: string }[]) =>
  definitions.toSorted((a, b) => (a.kind + a.name < b.kind + b.name ? -1 : 1))
const versions = (git: (...args: string[]) => string) =>
  git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/dipper')

test('pinned blobs respect the individual and aggregate byte limits, including multibyte comments', async (t) => {
  const definition = (name: string, bytes: number) => {
    const yaml = SHOP.replace('name: shop', 'name: ' + name).trimEnd() + '\n# naïve: 日🌱 '
    return yaml + 'x'.repeat(bytes - Buffer.byteLength(yaml))
  }
  const limit = 256 * 1024
  const path = 'definitions/aaa.yaml'
  const { repo, git, write, base } = await repository(t, { [path]: definition('first', limit) })
  const first = await load(repo)
  assert.equal(first.definitions.filter((d) => d.name === 'first').length, 1)
  assert.deepEqual(
    first.definitions.find((d) => d.name === 'shop'),
    workspace().shop,
  )
  await write(path, definition('first', limit + 1))
  git('commit', '-qam', 'One oversized file')
  await assert.rejects(load(repo), /Definition too large/)
  await write(path, definition('first', limit))
  for (const n of [2, 3, 4])
    await write('definitions/other_' + n + '.yaml', definition('other_' + n, limit))
  git('add', 'definitions')
  git('commit', '-qm', 'Too large overall')
  await assert.rejects(load(repo), /Workspace too large|maxBuffer/)
  assert.deepEqual(await load(repo, base), first)
})

test('a version is attributed to its publisher and its base', async (t) => {
  for (const format of ['sha1', 'sha256']) {
    const { repo, git, base } = await repository(t, {}, format)
    const revision = await commitVersion(repo, base, next(), publication)
    assert.equal(revision.length, base.length)
    assert.equal(
      git('show', '-s', '--format=%P|%an|%ae|%at|%cn|%ct|%(trailers:key=Dipper-Change)', revision),
      `${base}|maya|maya@dipper.invalid|1772600767|Dipper|1772600767|Dipper-Change: ${publication.change}`,
    )
    const saved = await load(repo, revision)
    assert.equal(saved.revision, revision)
    assert.deepEqual(byName(saved.definitions), byName(next()))
    assert.equal(versions(git), `refs/dipper/versions/${revision} ${revision}`)
  }
})

test('an edit keeps comments, paths and every other file', async (t) => {
  const { repo, git, base } = await repository(t, { 'other/bin.sh': 'true\n' })
  await symlink('README.md', join(repo, 'link'))
  await chmod(join(repo, 'other/bin.sh'), 0o755)
  // Git allows a filename in any encoding, even where this file system does not.
  const id = git('rev-parse', 'HEAD:README.md')
  git('add', '-A')
  execFileSync('git', ['update-index', '-z', '--index-info'], {
    cwd: repo,
    input: Buffer.concat([
      Buffer.from(`100644 ${id}\tcaf`),
      Buffer.from([0xe9, 0]),
      Buffer.from(`100644 ${id}\ta\tdefinitions\0`),
    ]),
  })
  git('commit', '-qm', 'Other files')
  const parent = git('rev-parse', 'HEAD')
  assert.notEqual(parent, base)
  const revision = await commitVersion(repo, parent, next(), publication)
  assert.equal(
    git('diff-tree', '-r', '--name-status', parent, revision),
    'M\tdefinitions/links/shop.yml',
  )
  assert.equal(
    git('show', revision + ':definitions/links/shop.yml'),
    SHOP.replace(/account: +sandbox/, 'account: live').trim(),
  )
})

test('definitions can be added, removed and changed inside', async (t) => {
  const { repo, git, write } = await repository(t, {
    // Holds another name, so the new group cannot take this path.
    'definitions/group/sales.yaml': 'kind: group\nname: legacy\nmembers: []\nallows: []\n',
  })
  // Setting a number under this tag would read back as null.
  await write(
    'definitions/refund.yaml',
    'kind: test_action\nname: refund\noverlap: [order]\nremembered_seconds: !!null null\n',
  )
  git('commit', '-qam', 'Tagged value')
  const base = git('rev-parse', 'HEAD')
  const all = workspace()
  const { review: _, ...kept } = all
  const definitions = [
    ...Object.values({
      ...kept,
      refund_order: {
        ...all.refund_order,
        input: {
          ...all.refund_order.input,
          properties: {
            ...all.refund_order.input.properties,
            order: { type: 'string', minLength: 1, maxLength: 99 },
          },
        },
      },
      // The same list twice must not become a YAML alias, which would be refused on reading.
      support: { ...all.support, allows: [...all.support.allows, ...all.support.allows] },
    }),
    { kind: 'group', name: 'legacy', members: [], allows: [] },
    { kind: 'group', name: 'sales', members: ['person/leo'], allows: all.support.allows },
  ]
  const revision = await commitVersion(repo, base, definitions, publication)
  assert.deepEqual(byName((await load(repo, revision)).definitions), byName(definitions))
  assert.deepEqual(git('diff-tree', '-r', '--name-status', base, revision).split('\n'), [
    'A\tdefinitions/group/sales-2.yaml',
    'M\tdefinitions/refund.yaml',
    'M\tdefinitions/refund_order.yaml',
    'D\tdefinitions/review.yaml',
    'M\tdefinitions/support.yaml',
  ])
})

test('the checkout is neither read nor changed', async (t) => {
  const { repo, git, write, base } = await repository(t)
  await write('definitions/links/shop.yml', 'staged edit')
  git('add', '-A')
  await write('definitions/links/shop.yml', 'unstaged edit')
  await write('notes.txt', 'untracked')
  const state = async () => [
    git('symbolic-ref', 'HEAD'),
    git('for-each-ref', 'refs/heads', 'refs/tags'),
    git('reflog', '--all'),
    await readFile(join(repo, '.git/config'), 'utf8'),
    await readFile(join(repo, '.git/index'), 'hex'),
    git('status', '--porcelain'),
  ]
  const before = await state()
  const revision = await commitVersion(repo, base, next(), publication)
  assert.deepEqual(await state(), before)
  assert.equal(await readFile(join(repo, 'definitions/links/shop.yml'), 'utf8'), 'unstaged edit')
  assert.deepEqual(byName((await load(repo, revision)).definitions), byName(next()))
})

test('a retry gives the same version, which survives garbage collection', async (t) => {
  const { repo, git, write, base } = await repository(t)
  const allows = [{ on: ['connection/shop'], may: ['test.refund'] }]
  const wanted = [...next(), { kind: 'group', name: 'sales', members: [], allows }]
  const first = await commitVersion(repo, base, wanted, publication)
  // The branch moves on and the version is reachable only through its own ref.
  await write('README.md', 'Changed\n')
  git('commit', '-qam', 'Unrelated')
  git('reflog', 'expire', '--expire=now', '--all')
  git('gc', '-q', '--prune=now')
  assert.deepEqual(byName((await load(repo, first)).definitions), byName(wanted))

  // As Postgres returns it: other key and definition order.
  const reordered = wanted.toReversed().map((d) => ({
    name: d.name,
    ...Object.fromEntries(Object.entries(d).toReversed()),
    kind: d.kind,
  }))
  const again = await Promise.all(
    [reordered, wanted, reordered].map((d) => commitVersion(repo, base, d, publication)),
  )
  assert.deepEqual(again, [first, first, first])

  // A crash after writing the commit but before creating the ref.
  git('update-ref', '-d', 'refs/dipper/versions/' + first)
  const raced = await Promise.all(
    [1, 2, 3].map(() => commitVersion(repo, base, wanted, publication)),
  )
  assert.deepEqual(raced, [first, first, first])
  assert.equal(versions(git), `refs/dipper/versions/${first} ${first}`)
})

test('a version ref that points elsewhere is refused, not moved', async (t) => {
  const { repo, git, base } = await repository(t)
  const revision = await commitVersion(repo, base, next(), publication)
  const ref = 'refs/dipper/versions/' + revision
  git('update-ref', ref, base)
  await assert.rejects(commitVersion(repo, base, next(), publication))
  assert.equal(git('rev-parse', ref), base)
  // A branch at the right commit is still a branch, and can move later.
  git('branch', 'other', revision)
  git('symbolic-ref', ref, 'refs/heads/other')
  await assert.rejects(commitVersion(repo, base, next(), publication))
  assert.equal(git('symbolic-ref', ref), 'refs/heads/other')
  assert.equal(git('rev-parse', 'main'), base)
})

test('repository settings cannot run programs or change the commit', async (t) => {
  const { repo, git, base } = await repository(t, {
    '.gitattributes': '* filter=evil text eol=crlf\n',
  })
  const revision = await commitVersion(repo, base, next(), publication)
  git('update-ref', '-d', 'refs/dipper/versions/' + revision)
  const ran = join(repo, 'ran')
  const evil = `touch '${ran}' #`
  for (const hook of ['reference-transaction', 'post-index-change'])
    await writeFile(join(repo, '.git/hooks', hook), '#!/bin/sh\n' + evil, { mode: 0o755 })
  git('config', 'hook.evil.command', evil)
  git('config', 'hook.evil.event', 'reference-transaction')
  git('config', 'filter.evil.clean', evil)
  git('config', 'core.fsmonitor', evil)
  git('config', 'commit.gpgSign', 'true')
  git('config', 'gpg.program', evil)
  git('config', 'i18n.commitEncoding', 'ISO-8859-1')
  assert.equal(await commitVersion(repo, base, next(), publication), revision)
  assert.equal(existsSync(ran), false)
  assert.equal(versions(git), `refs/dipper/versions/${revision} ${revision}`)
  // The hooks above are real: an ordinary ref update runs them.
  git('update-ref', 'refs/other', base)
  assert.equal(existsSync(ran), true)
})

test('refuses unsafe bases and invalid publications without leaving a version', async (t) => {
  const { repo, git, base } = await repository(t, { 'nested/definitions/shop.yaml': SHOP })
  const refused = (
    from: string,
    definitions: Parameters<typeof commitVersion>[2] = next(),
    change: Partial<typeof publication> = {},
    where = repo,
  ) => assert.rejects(commitVersion(where, from, definitions, { ...publication, ...change }))

  git('tag', '-am', 'Tagged', 'v1')
  const objects = git('count-objects')
  for (const from of ['HEAD', '--all', base.slice(0, 12), base.toUpperCase(), 'f'.repeat(40)])
    await refused(from)
  await refused(git('rev-parse', 'v1'))
  await assert.rejects(load(repo, git('rev-parse', 'v1')), /Expected a commit/)
  await refused(git('rev-parse', 'HEAD^{tree}'))
  await refused(base, next(), {}, join(repo, 'nested'))
  await assert.rejects(load(join(repo, 'nested')), /Expected the root/)

  await refused(base, next(), { person: 'maya <x@example.com>' })
  await refused(base, next(), { change: 'x\n\nDipper-Change: y' })
  await refused(base, next(), { at: new Date(Number.NaN) })
  await refused(base, [])
  await refused(base, [...next(), ...next()])
  await refused(base, [...next(), { kind: 'group', name: '../escape', members: [], allows: [] }])
  const groups = (count: number, members: string[]) =>
    Array.from({ length: count }, (_, n) => ({ kind: 'group', name: 'g' + n, members, allows: [] }))
  await refused(base, groups(257, []))
  await refused(
    base,
    groups(
      250,
      Array.from({ length: 200 }, (_, n) => 'person/member_with_a_long_name_' + n),
    ),
  )

  assert.equal(git('count-objects'), objects)

  await rm(join(repo, 'definitions/links/shop.yml'))
  await symlink('../../README.md', join(repo, 'definitions/links/shop.yml'))
  git('add', '-A')
  git('commit', '-qm', 'Symlinked file')
  await refused(git('rev-parse', 'HEAD'))
  await assert.rejects(load(repo), /Expected YAML definition files/)
  await rm(join(repo, 'definitions'), { recursive: true })
  await symlink('elsewhere', join(repo, 'definitions'))
  git('add', '-A')
  git('commit', '-qm', 'Symlinked folder')
  await refused(git('rev-parse', 'HEAD'))
  assert.equal(versions(git), '')
})
