import { isMap, isScalar, isSeq, LineCounter, parseDocument } from 'yaml'
import { checked, matches, Refusal, shapeProblem, Workspace, type Check } from '@dipper/kernel'
import { checkRoutines } from '@dipper/work'
import { address, compile, files, headCommit, identified, SourceError } from './version.ts'

type Found = Awaited<ReturnType<typeof files>>
type Path = readonly string[]
interface Problem {
  code: 'repository' | 'yaml' | 'shape' | 'contract'
  message: string
  file?: string
  line?: number
  column?: number
  /** The parser's own code, such as BAD_INDENT. */
  yaml?: string
  /** The other definition with the same address. */
  other?: string
}
export type Validation =
  | { ok: true; revision: string; definitions: number }
  | { ok: false; revision: string | null; problem: Problem }

// Validators identify a failure by a fixed message. Translate only the ones listed here:
// others, such as the calendar's, can repeat a value from the workspace.
const CONTRACTS = new Map<string, [field: Path, message: string]>(
  Object.entries({
    'Duplicate definition': [['name'], 'Another definition has the same kind and name.'],
    'Cannot edit membership of everyone': [
      ['members'],
      'group/everyone always includes everyone. Leave its members empty.',
    ],
    'Invalid service membership': [
      ['members'],
      'Each service member must be defined, and a service cannot join group/admins.',
    ],
    'Missing service owner': [['owner'], 'The owner must be a defined group.'],
    'Missing visibility group': [[], 'Every group in who and except must be defined.'],
    'Missing visibility target': [['hide'], 'Every hidden dataset and column must be defined.'],
    'Missing approval group': [['rule'], 'The approval group must be defined.'],
    'Unsupported definition kind': [['kind'], 'This kind is not supported.'],
    'A manual routine cannot supply a record': [
      ['function'],
      'A manual routine cannot run a function that has acts_on.',
    ],
    'Missing routine dependency': [
      [],
      'A manual routine needs a defined external function, a test connection for its action, and a defined service in run_as.',
    ],
    'Invalid editable dataset': [[], 'This editable dataset does not match its schema.'],
    'An editable dataset needs one generated column, named by its grain': [
      ['grain'],
      'An editable dataset needs exactly one generated column, named by its grain.',
    ],
    'Reserved column name': [['columns'], 'A column uses a reserved name.'],
    'Invalid unique_when': [
      ['unique_when'],
      'unique_when needs 1 to 4 required choice, integer or date columns and one non-default needs_person value.',
    ],
    'Invalid column bounds': [['columns'], 'A column has min greater than max.'],
    'Invalid column default': [['columns'], 'A column default must be one of its values.'],
    'Missing or incompatible producer': [
      ['produced_by'],
      'produced_by must name a write function whose output is this dataset.',
    ],
    'Missing source': [['steps'], 'The step needs a defined connection for its source connector.'],
    'Missing action': [['steps'], 'The step must use a defined test_action.'],
    'Every field must be required': [
      [],
      'In every input form, required must list exactly the fields in properties.',
    ],
    'Invalid field bounds': [
      [],
      'An input field has a minimum above its maximum, or allows more than 4096 characters.',
    ],
    'A record action must overlap on its generated key': [
      ['acts_on'],
      'acts_on must name an editable dataset, and the test_action overlap must list only its generated grain column.',
    ],
    'A prompt cannot replace a record column': [
      ['steps'],
      'An input step cannot ask for a field that is a column of the acts_on dataset.',
    ],
    'Expected a non-default protected mark': [
      ['acts_on', 'where'],
      'acts_on.where must name a needs_person column and one of its values other than the default.',
    ],
    'Action inputs must name compatible record columns': [
      ['input'],
      'With acts_on, every input field must match a dataset column in name and type.',
    ],
    'Invalid overlap fields': [
      ['input'],
      'Every overlap field of the test_action must be a required input of this function.',
    ],
    'Invalid input step': [
      ['steps'],
      'Check the input step: it needs its own ID, an expiry of at most 7 days, new field names, and at most 32 fields in total.',
    ],
    'Incompatible overlap field types': [
      ['input'],
      'Functions that use the same test_action must give its overlap fields the same types.',
    ],
    'Invalid stored data': [[], 'This refers to a definition that does not match its schema.'],
  }),
)

function contract(error: unknown, kind: string): [field: Path, message: string] {
  if (error instanceof Refusal && kind === 'function')
    return [
      ['outputs'],
      'The output dataset must be defined and name this function in produced_by.',
    ]
  if (error instanceof Refusal && kind === 'routine')
    return [
      ['function'],
      'A daily routine needs a test.notify function on a test connection, without acts_on or an input step. Its only inputs and overlap fields are day (10 characters) and routine.',
    ]
  if (error instanceof RangeError && kind === 'routine')
    return [
      ['trigger'],
      'Use a daily schedule like "0 8 * * *" and a timezone like America/Denver.',
    ]
  if (error instanceof RangeError && kind === 'dataset')
    return [['timezone'], 'Use a timezone like America/Denver.']
  const known = error instanceof Error && CONTRACTS.get(error.message)
  return known || [[], 'This definition conflicts with another definition or a platform rule.']
}

/** The line of the deepest part of `path` that the file contains. */
function lineOf(source: string, path: Path): number {
  const lineCounter = new LineCounter()
  let node: unknown = parseDocument(source, { stringKeys: true, lineCounter }).contents
  let offset = isMap(node) ? (node.range?.[0] ?? 0) : 0
  for (const part of path) {
    if (isMap(node)) {
      const pair = node.items.find(({ key }) => isScalar(key) && key.value === part)
      if (!pair || !isScalar(pair.key)) break
      offset = pair.key.range?.[0] ?? offset
      node = pair.value
    } else if (isSeq(node)) {
      const item = node.items[Number(part)]
      if (!isMap(item) && !isSeq(item) && !isScalar(item)) break
      offset = item.range?.[0] ?? offset
      node = item
    } else break
  }
  return lineCounter.linePos(offset).line
}

function locate(found: Found, last: Check | undefined, error: unknown): Problem {
  const isCube = (v: unknown) =>
    typeof v === 'object' && v !== null && 'kind' in v && v.kind === 'cube'
  const at = (index: number, path: Path) => {
    const file = found[index]
    return (
      file && {
        file: 'definitions/' + file.path,
        line: lineOf(file.source, isCube(file.definition) ? ['cubes', '0', ...path] : path),
      }
    )
  }
  // The complete list is checked before any one definition.
  if (!last) {
    const index = found.findIndex(({ definition }) => !matches(identified, definition))
    if (index >= 0)
      return {
        code: 'shape',
        message: isCube(found[index]?.definition)
          ? 'A cube needs a name in lowercase snake_case, at most 63 characters.'
          : 'Every definition needs a kind and a name in lowercase snake_case, at most 63 characters.',
        ...at(index, shapeProblem(identified, found[index]?.definition)?.path ?? []),
      }
  }
  const seen = new Map<string, number>()
  if (!last || (error instanceof Error && error.message === 'Duplicate definition'))
    for (const [index, { definition }] of found.entries()) {
      const first = seen.get(address(definition))
      if (first !== undefined) {
        const other = at(first, [])?.file
        const [path, message] = contract(new Error('Duplicate definition'), '')
        return { code: 'contract', message, ...at(index, path), ...(other && { other }) }
      }
      seen.set(address(definition), index)
    }
  if (!last) return { code: 'contract', message: 'These definitions are not a valid workspace.' }
  const definition = found[last.index]?.definition
  if (last.schema) {
    const shape = shapeProblem(last.schema, definition)
    return {
      code: 'shape',
      message: shape?.message ?? 'This definition does not match its schema.',
      ...at(last.index, shape?.path ?? []),
    }
  }
  const [path, message] = contract(error, checked(identified, definition).kind)
  return { code: 'contract', message, ...at(last.index, path) }
}

/**
 * Checks the definitions committed at `HEAD` exactly as installation does. It only reads Git
 * objects: no database, settings, network or writes. Results name files, lines and platform
 * rules, never a value from the workspace.
 */
export async function validate(repo: string): Promise<Validation> {
  let revision: string | null = null
  let found: Found
  try {
    revision = await headCommit(repo)
    found = await files(repo, revision)
  } catch (error) {
    const problem: Problem =
      error instanceof SourceError
        ? {
            code: error.detail.yaml ? 'yaml' : 'repository',
            message: error.message,
            ...error.detail,
          }
        : {
            code: 'repository',
            message: revision
              ? 'Git could not read the committed definitions. Check for missing objects or a workspace over 1 MiB.'
              : 'REPO must be the root of a readable Git repository with at least one commit.',
          }
    return { ok: false, revision, problem }
  }
  let last: Check | undefined
  try {
    const observe = (check: Check) => (last = check)
    const snapshot = compile(revision, found, observe)
    const workspace = new Workspace(snapshot)
    checkRoutines(workspace, observe)
    if (!workspace.hasAdminCandidate()) {
      const admins = found.find(({ definition }) => address(definition) === 'group/admins')
      return {
        ok: false,
        revision,
        problem: {
          code: 'contract',
          message: 'Define group/admins and include at least one person.',
          ...(admins && {
            file: 'definitions/' + admins.path,
            line: lineOf(admins.source, ['members']),
          }),
        },
      }
    }
    return { ok: true, revision, definitions: snapshot.definitions.length }
  } catch (error) {
    return { ok: false, revision, problem: locate(found, last, error) }
  }
}
