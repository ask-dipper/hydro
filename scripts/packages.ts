// Keeps package boundaries real: see docs/architecture/engineering.md#package-boundaries.
import { existsSync, globSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

// Only the named package may depend on each of these.
const OWNERS: Record<string, string> = {
  'snowflake-sdk': 'data',
  '@dbos-inc/dbos-sdk': 'durable',
  '@earendil-works/pi-ai': 'model',
  '@modelcontextprotocol/server': 'mcp',
  '@modelcontextprotocol/client': 'mcp',
}

type Json = Record<string, unknown>
const isJson = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function readJson(path: string): Json {
  const value: unknown = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  return isJson(value) ? value : {}
}
const part = (json: Json, key: string): Json => {
  const value = json[key]
  return isJson(value) ? value : {}
}

export function checkPackages(root: string): string[] {
  const problems: string[] = []
  for (const manifest of globSync('packages/*/package.json', { cwd: root }).sort()) {
    const folder = dirname(manifest)
    const json = readJson(join(root, manifest))
    const dependencies = [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ].flatMap((kind) => Object.keys(part(json, kind)))
    for (const [dependency, owner] of Object.entries(OWNERS))
      if (dependencies.includes(dependency) && basename(folder) !== owner)
        problems.push(`${manifest}: only packages/${owner} may depend on ${dependency}`)

    const tsconfig = readJson(join(root, folder, 'tsconfig.json'))
    if (tsconfig['extends'] !== '../../tsconfig.base.json')
      problems.push(`${folder}/tsconfig.json: must extend ../../tsconfig.base.json`)
    const options = part(tsconfig, 'compilerOptions')
    if (options['rootDir'] !== 'src')
      problems.push(`${folder}/tsconfig.json: must set rootDir to "src"`)
    for (const option of Object.keys(options))
      if (
        option !== 'rootDir' &&
        option in part(readJson(join(root, 'tsconfig.base.json')), 'compilerOptions')
      )
        problems.push(`${folder}/tsconfig.json: must not override ${option}`)
  }
  return problems
}

if (import.meta.main) {
  const problems = checkPackages(resolve(import.meta.dirname, '..'))
  for (const problem of problems) console.log(problem)
  process.exitCode = problems.length > 0 ? 1 : 0
}
