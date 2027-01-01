import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { stringify } from 'yaml'
import { matches, name } from '@dipper/kernel'
import { validate, type Validation } from './validate.ts'
import { git } from './version.ts'

const refused = (message: string, code: 'repository' | 'shape' = 'repository'): Validation => ({
  ok: false,
  revision: null,
  problem: { code, message },
})
const failedWith = (error: unknown, ...codes: string[]) =>
  error instanceof Error && 'code' in error && codes.includes(String(error.code))

const present = async (path: string) => {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (failedWith(error, 'ENOENT')) return false
    throw error
  }
}

// Whoever can write to a parent can swap the new directory for another one. Every level counts.
// A sticky directory such as /tmp only lets the owner of an entry replace it.
async function parentProblem(parent: string): Promise<string | undefined> {
  for (let at = parent; ; at = dirname(at)) {
    const { mode, uid } = await lstat(at)
    if ((uid !== 0 && uid !== process.getuid?.()) || (mode & 0o022 && !(mode & 0o1000)))
      return 'Another user could replace this directory. Choose a parent that only you can write to, at every level.'
    if (
      basename(at).toLowerCase() === '.git' ||
      ((await present(join(at, 'HEAD'))) &&
        ((await present(join(at, 'objects'))) || (await present(join(at, 'commondir')))))
    )
      return 'DIRECTORY must not be inside the internal files of a Git repository.'
    if (at === dirname(at)) return undefined
  }
}

/**
 * Creates a private Git repository whose only commit makes one person an administrator. It writes
 * nothing outside the new directory. After a failure it leaves that directory for the host to
 * inspect: deleting could remove files that someone else has since put there. Results never
 * include a path, the name or Git output.
 */
export async function init(directory: string, admin: string): Promise<Validation> {
  if (!matches(name, admin))
    return refused(
      'ADMIN_NAME must be lowercase snake_case, start with a letter and have at most 63 characters, such as maya_chen.',
      'shape',
    )
  // pnpm runs scripts from the platform checkout, so a relative path would end up there.
  if (!isAbsolute(directory)) return refused('DIRECTORY must be an absolute path.')
  // Resolving ".." lexically can name a different parent from walking
  // through a symlink. Never create a Git metadata directory either.
  if (directory.split('/').includes('..') || basename(resolve(directory)).toLowerCase() === '.git')
    return refused('Use a direct path without .. or a .git destination.')
  let repo: string
  try {
    const wanted = resolve(directory)
    const parent = await realpath(dirname(wanted))
    if (parent !== dirname(wanted))
      return refused(
        'Use the physical path to the parent, without links. Run pwd -P in it to check.',
      )
    repo = join(parent, basename(wanted))
    // mkdir decides whether the destination is new. This only gives the clearer reason first.
    if (await present(repo)) return refused('DIRECTORY already exists. Choose a new one.')
    const problem = await parentProblem(parent)
    if (problem) return refused(problem)
    await mkdir(repo, { mode: 0o700 })
  } catch (error) {
    if (failedWith(error, 'EEXIST')) return refused('DIRECTORY already exists. Choose a new one.')
    return refused(
      failedWith(error, 'ENOENT', 'ENOTDIR')
        ? 'The parent of DIRECTORY must be an existing directory.'
        : 'Could not create DIRECTORY. Check its name and the permissions of its parent.',
    )
  }
  try {
    await git(repo, ['init', '--quiet', '--template=', '--initial-branch=main'])
    await mkdir(join(repo, 'definitions/group'), { recursive: true })
    const file = 'definitions/group/admins.yaml'
    const admins = { kind: 'group', name: 'admins', members: ['person/' + admin], allows: [] }
    await writeFile(join(repo, file), stringify(admins), { flag: 'wx' })
    // Name the repository, so that Git never searches upward and finds a surrounding one.
    const env = {
      GIT_DIR: '.git',
      GIT_ATTR_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Dipper',
      GIT_AUTHOR_EMAIL: 'dipper@dipper.invalid',
      GIT_COMMITTER_NAME: 'Dipper',
      GIT_COMMITTER_EMAIL: 'dipper@dipper.invalid',
    }
    await git(repo, ['add', '--', file], { env })
    await git(repo, ['commit', '--quiet', '--message=Create workspace'], { env })
    const result = await validate(repo)
    if (result.ok) return result
  } catch {
    // Git's own error can contain the path. The answer below is enough to act on.
  }
  return refused(
    'Setup did not finish. DIRECTORY now holds an incomplete workspace. Check that Git works and the disk has space, then run init again with a new directory.',
  )
}
