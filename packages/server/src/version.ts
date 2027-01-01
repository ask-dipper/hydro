import { execFile } from 'node:child_process'
import { isDeepStrictEqual, promisify } from 'node:util'
import { isMap, LineCounter, parseDocument, stringify } from 'yaml'
import { checked, name, Type, uuid, type Check, type Snapshot } from '@dipper/kernel'
import { definitions as validated } from '@dipper/work'

const run = promisify(execFile)
const MAX_FILES = 256
const MAX_FILE_BYTES = 256 * 1024
const MAX_BYTES = 1024 * 1024
const YAML = { lineWidth: 0 }
export const identified = Type.Object({ kind: name, name })
const commitId = Type.String({ pattern: '^[a-f0-9]{40}([a-f0-9]{24})?$' })

type Json = Record<string, unknown>

/** A problem with committed files. Its message and detail are safe to show: never file contents. */
export class SourceError extends Error {
  readonly detail: { file?: string; line?: number; column?: number; yaml?: string }
  constructor(message: string, detail: SourceError['detail'] = {}) {
    super(message)
    this.detail = detail
  }
}

const isJson = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// Workspace repositories are untrusted. Ignore personal and system settings, and override each
// repository setting that could run a program or change what these commands write. Hooks can
// come from files or from config. Git does not flush new objects to disk by default, but the
// database is about to rely on them.
const SETTINGS = [
  'core.hooksPath=/dev/null',
  'hook.reference-transaction.enabled=false',
  'core.fsmonitor=false',
  'core.fsync=committed,reference',
  'core.fsyncMethod=fsync',
  'i18n.commitEncoding=UTF-8',
].flatMap((setting) => ['-c', setting])

/** Runs Git with none of the caller's environment or settings. Its errors can contain paths. */
export async function git(
  repo: string,
  args: string[],
  {
    input = '',
    env = {},
    maxBuffer = MAX_FILE_BYTES,
  }: { input?: string | Buffer; env?: NodeJS.ProcessEnv; maxBuffer?: number } = {},
): Promise<Buffer> {
  const running = run('git', ['--no-replace-objects', ...SETTINGS, ...args], {
    cwd: repo,
    timeout: 5000,
    maxBuffer,
    encoding: 'buffer',
    env: {
      PATH: process.env['PATH'],
      LC_ALL: 'C',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_NO_LAZY_FETCH: '1',
      ...env,
    },
  })
  // If Git exits before reading its input, its exit status is the useful error, not the pipe's.
  running.child.stdin?.on('error', () => undefined)
  running.child.stdin?.end(input)
  return (await running).stdout
}
const line = async (...args: Parameters<typeof git>) => (await git(...args)).toString().trim()

function parse(source: string) {
  const lineCounter = new LineCounter()
  const file = parseDocument(source, { stringKeys: true, prettyErrors: false, lineCounter })
  const [problem] = [...file.errors, ...file.warnings]
  if (problem) {
    const { line, col } = lineCounter.linePos(problem.pos[0])
    throw new SourceError('Invalid YAML', { yaml: problem.code, line, column: col })
  }
  return file
}
const read = (source: string): unknown => parse(source).toJS({ maxAliasCount: 0 })

// A Cube document wraps its only definition in a list. Keep the wrapper
// in Git and edit the mapping inside it, so other fields keep their comments.
function oneCube(raw: Json) {
  if (!Object.hasOwn(raw, 'cubes')) return undefined
  const list = raw['cubes']
  if (
    Object.keys(raw).length !== 1 ||
    !Array.isArray(list) ||
    list.length !== 1 ||
    !isJson(list[0]) ||
    Object.hasOwn(list[0], 'kind')
  )
    throw new SourceError('Expected one cube under cubes, without a kind')
  return list[0]
}

function readFile(path: string, source: string): unknown {
  const file = 'definitions/' + path
  try {
    const raw = read(source)
    // Cube YAML is the one format without a kind at the top level.
    // Internally a change addresses the one cube like other definitions.
    if (!isJson(raw)) return raw
    const body = oneCube(raw)
    if (body) return { kind: 'cube', ...body }
    if (raw['kind'] === 'cube') throw new SourceError('Use cubes with one entry, without a kind')
    return raw
  } catch (error) {
    if (error instanceof SourceError)
      throw new SourceError(error.message, { file, ...error.detail })
    if (!(error instanceof ReferenceError))
      throw new SourceError('Cannot read this YAML. Check its nesting and structure.', {
        file,
        yaml: 'INVALID',
      })
    throw new SourceError('Invalid YAML: write shared values out instead of using an alias', {
      file,
      yaml: 'ALIAS',
    })
  }
}

export const address = (definition: unknown) => {
  const { kind, name } = checked(identified, definition)
  return kind + '/' + name
}

// Read blobs, never paths in the working tree. An edit, symlink or moving branch cannot
// change which bytes are attributed to this revision.
export async function files(repo: string, revision: string) {
  if ((await line(repo, ['rev-parse', '--show-prefix'])) !== '')
    throw new SourceError('Expected the root of a workspace repository')
  const entries = (await git(repo, ['ls-tree', '-rz', revision, '--', 'definitions/']))
    .toString()
    .split('\0')
    .filter(Boolean)
  if (!entries.length || entries.length > MAX_FILES)
    throw new SourceError('Expected 1–256 workspace files committed under definitions/')
  const names = entries.map((entry) => {
    const [, id, path] =
      /^100644 blob ([a-f0-9]{40,64})\tdefinitions\/([a-z0-9_/-]+\.ya?ml)$/.exec(entry) ?? []
    if (!id || !path)
      throw new SourceError(
        'Expected YAML definition files: under definitions/, use only regular, non-executable .yaml or .yml files with lowercase names',
      )
    return { id, path }
  })
  // One Git process, still addressed exclusively by pinned object IDs.
  // Each header plus the two LF delimiters fits in 96 bytes, even for
  // SHA-256. Enforce both content budgets separately from the pipe limit.
  const batch = await git(repo, ['cat-file', '--batch'], {
    input: names.map(({ id }) => id + '\n').join(''),
    maxBuffer: MAX_BYTES + 96 * names.length,
  })
  let offset = 0
  let bytes = 0
  const found = names.map(({ id, path }) => {
    const newline = batch.indexOf(10, offset)
    if (newline < 0 || newline - offset > 94) throw new Error('Missing blob header')
    const header = batch.toString('latin1', offset, newline)
    const [, oid, size] = /^([a-f0-9]+) blob ([0-9]+)$/.exec(header) ?? []
    if (oid !== id || !size) throw new Error('Unexpected Git object')
    const length = Number(size)
    if (length > MAX_FILE_BYTES)
      throw new SourceError('Definition too large: the limit is 256 KiB', {
        file: 'definitions/' + path,
      })
    const start = newline + 1
    const end = start + length
    if (batch[end] !== 10) throw new Error('Incomplete blob')
    offset = end + 1
    const source = batch.toString('utf8', start, end)
    bytes += Buffer.byteLength(source)
    if (bytes > MAX_BYTES) throw new SourceError('Workspace too large: the limit is 1 MiB')
    return { path, id, source, definition: readFile(path, source) }
  })
  if (offset !== batch.length) throw new Error('Unexpected Git response')
  return found
}

type Found = Awaited<ReturnType<typeof files>>

const commitOf = (repo: string, wanted: string) =>
  line(repo, ['rev-parse', '--verify', wanted + '^{commit}'])
export const headCommit = (repo: string) => commitOf(repo, 'HEAD')

/** The one path from committed files to a checked snapshot, for installing and for validating. */
export function compile(revision: string, found: Found, observe?: (check: Check) => void) {
  return validated({ revision, definitions: found.map((file) => file.definition) }, observe)
}

async function open(repo: string, revision?: string) {
  const wanted = revision === undefined ? 'HEAD' : checked(commitId, revision)
  const commit = await commitOf(repo, wanted)
  // Refuse a tag, or a short name for a longer ID.
  if (revision !== undefined && commit !== revision) throw new Error('Expected a commit')
  const found = await files(repo, commit)
  return { snapshot: compile(commit, found), found }
}

/** Reads the complete set of definitions at an exact commit, or at `HEAD`. */
export async function load(repo: string, revision?: string): Promise<Snapshot> {
  return (await open(repo, revision)).snapshot
}

// Postgres reorders JSON keys. Use one order so that a replay writes the same bytes. This also
// copies shared values, which YAML would otherwise write as aliases that load refuses.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (!isJson(value)) return value
  const rank = (key: string) => (key === 'kind' ? 0 : key === 'name' ? 1 : 2)
  return Object.fromEntries(
    Object.keys(value)
      .sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1))
      .map((key) => [key, canonical(value[key])]),
  )
}

// Change only the fields that differ, so that comments elsewhere in the file survive.
function edit(source: string, next: unknown): string {
  const file = parse(source)
  const visit = (path: (string | number)[], before: Json, after: Json) => {
    for (const key of Object.keys(before))
      if (!Object.hasOwn(after, key)) file.deleteIn([...path, key])
    for (const [key, value] of Object.entries(after)) {
      const old = Object.hasOwn(before, key) ? before[key] : undefined
      const at = [...path, key]
      if (isDeepStrictEqual(old, value)) continue
      if (isJson(old) && isJson(value) && isMap(file.getIn(at))) visit(at, old, value)
      else file.setIn(at, isJson(value) || Array.isArray(value) ? file.createNode(value) : value)
    }
  }
  const before: unknown = file.toJS({ maxAliasCount: 0 })
  if (!isJson(before) || !isJson(next)) throw new Error('Expected a definition')
  const oldCube = oneCube(before)
  const newCube = oneCube(next)
  if (oldCube && newCube) visit(['cubes', 0], oldCube, newCube)
  else visit([], before, next)
  const text = file.toString(YAML)
  // An explicit tag can give the new value another type. Then rewrite the whole file.
  return isDeepStrictEqual(read(text), next) ? text : stringify(next, YAML)
}

function yamlValue(value: unknown) {
  if (!isJson(value) || value['kind'] !== 'cube') return value
  const { kind: _, ...body } = value
  return { cubes: [body] }
}

// Give each definition its text: the original where nothing changed, at its original path.
function arrange(current: Found, next: ReadonlyMap<string, unknown>) {
  const result = new Map<string, { id: string } | { source: string }>()
  const added = new Map(next)
  for (const { path, id, source, definition } of current) {
    const key = address(definition)
    if (!added.has(key)) continue
    const value = added.get(key)
    added.delete(key)
    result.set(
      path,
      isDeepStrictEqual(definition, value) ? { id } : { source: edit(source, yamlValue(value)) },
    )
  }
  for (const key of added.keys()) {
    let path = key + '.yaml'
    for (let n = 2; result.has(path); n++) path = `${key}-${n}.yaml`
    result.set(path, { source: stringify(yamlValue(added.get(key)), YAML) })
  }
  return result
}

// Build trees directly. This needs no index or working tree, so the caller's stay untouched.
async function writeTree(repo: string, blobs: [path: string, id: string][]): Promise<string> {
  const entries: string[] = []
  const groups = Map.groupBy(blobs, ([path]) => path.split('/', 1).join())
  for (const [head, group] of groups)
    for (const [path, id] of group) if (path === head) entries.push(`100644 blob ${id}\t${head}\0`)
  for (const [head, group] of groups) {
    const inside = group.filter(([path]) => path !== head)
    if (!inside.length) continue
    const id = await writeTree(
      repo,
      inside.map(([path, blob]) => [path.slice(head.length + 1), blob]),
    )
    entries.push(`040000 tree ${id}\t${head}\0`)
  }
  return line(repo, ['mktree', '-z'], { input: entries.join('') })
}

export async function pinned(repo: string, revision: string) {
  checked(commitId, revision)
  const ref = 'refs/dipper/versions/' + revision
  return (
    (await line(repo, ['for-each-ref', '--format=%(refname) %(objectname)%(symref)', ref])) ===
    ref + ' ' + revision
  )
}

// A ref keeps garbage collection from removing the version. Create it once and never move it.
export async function keep(repo: string, revision: string) {
  if (await pinned(repo, revision)) return
  const ref = 'refs/dipper/versions/' + revision
  try {
    await git(repo, ['update-ref', '--no-deref', ref, revision, '0'.repeat(revision.length)])
  } catch (error) {
    // An identical publication may have created it first.
    if (!(await pinned(repo, revision))) throw error
  }
}

/**
 * Writes a complete set of definitions as a commit on `base` and returns its ID. It does not
 * put the version in force, and never touches a branch, the index or the working tree.
 * The same arguments give the same commit, so a retry is safe. `at` is kept to the second.
 */
export async function commitVersion(
  repo: string,
  base: string,
  definitions: Snapshot['definitions'],
  publication: { change: string; person: string; at: Date },
): Promise<string> {
  const change = checked(uuid, publication.change)
  const person = checked(name, publication.person)
  const seconds = Math.floor(publication.at.getTime() / 1000)
  if (!Number.isSafeInteger(seconds) || seconds < 0) throw new Error('Invalid publication time')
  if (definitions.length > MAX_FILES || JSON.stringify(definitions).length > MAX_BYTES)
    throw new Error('Workspace too large')
  // `base` must be a complete workspace version, not just any commit.
  const { found } = await open(repo, base)
  const next = new Map(
    validated({ revision: base, definitions }).definitions.map((d) => [address(d), canonical(d)]),
  )

  const planned = arrange(found, next)
  const blobs: [string, string][] = []
  for (const [path, file] of planned)
    blobs.push([
      path,
      'id' in file
        ? file.id
        : await line(repo, ['hash-object', '-w', '--no-filters', '--stdin'], {
            input: file.source,
          }),
    ])
  const folder = await writeTree(repo, blobs)
  // Other files can have names that are not UTF-8. Latin-1 carries every byte through unchanged.
  const others = (await git(repo, ['ls-tree', '-z', base]))
    .toString('latin1')
    .split('\0')
    .filter((entry) => entry && !/^\d+ \w+ \w+\tdefinitions$/.test(entry))
  const root = [...others, `040000 tree ${folder}\tdefinitions`].map((e) => e + '\0').join('')
  const tree = await line(repo, ['mktree', '-z'], { input: Buffer.from(root, 'latin1') })

  const date = `@${seconds} +0000`
  const revision = await line(repo, ['commit-tree', tree, '-p', base], {
    input: `Publish workspace change\n\nDipper-Change: ${change}\n`,
    env: {
      GIT_AUTHOR_NAME: person,
      GIT_AUTHOR_EMAIL: person + '@dipper.invalid',
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: 'Dipper',
      GIT_COMMITTER_EMAIL: 'dipper@dipper.invalid',
      GIT_COMMITTER_DATE: date,
    },
  })
  const saved = await load(repo, revision)
  if (!isDeepStrictEqual(new Map(saved.definitions.map((d) => [address(d), d])), next))
    throw new Error('Saved version does not match')
  await keep(repo, revision)
  return revision
}
