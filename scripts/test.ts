// Use Node's normal process isolation and the same test globs as --test.
// Start long journeys first so a late crash test doesn't keep a single
// worker busy while the other fourteen sit idle. These are order hints
// from one profile, never a list of tests to include or exclude.
import { globSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { resolve } from 'node:path'
import { run } from 'node:test'
import { spec } from 'node:test/reporters'

const early = `
crash dispatch approver-membership allowance packages/durable/test/durable
conversation plans quarantine routine overlap recovery
resume build-access connection record-copy people changes
input records preflight delegation
dataset-rows turn-access publication-guards settlement build
build-recovery unique-records mcp packages/server/test/validate turn-recovery
context readers request packages/cli/test/wait history
private packages/server/test/device postgres outside-read
packages/cli/test/chat packages/identity/test/identity preview
packages/server/test/version packages/server/test/init
packages/kernel/test/outside-read packages/publication/test/publication
packages/data/test/driver packages/kernel/test/operation packages/kernel/test/context
packages/kernel/test/db packages/cli/test/transport shopify-wire shopify-action
`
  .trim()
  .split(/\s+/)
  .map((stem) => resolve((stem.includes('/') ? '' : 'test/') + stem + '.test.ts'))
const priority = new Map(early.map((file, i) => [file, early.length - i]))
const patterns = ['test/**/*.test.ts', 'packages/*/test/**/*.test.ts']
const allFiles = patterns
  .flatMap((pattern) => {
    const matches = globSync(pattern)
    if (!matches.length) throw new Error('No tests for ' + pattern)
    return matches.map((path) => resolve(path))
  })
  .sort()
  .sort((a, b) => (priority.get(b) ?? 0) - (priority.get(a) ?? 0))

// Optional `--shard=K/N` splits the priority-ordered list round-robin so each
// shard receives an even mix of slow and fast files on both laptops and CI.
let files = allFiles
const args = process.argv.slice(2)
if (args.length === 1 && args[0]?.startsWith('--shard=')) {
  const match = /^--shard=([1-9]\d*)\/([1-9]\d*)$/.exec(args[0])
  const index = Number(match?.[1])
  const total = Number(match?.[2])
  if (!match || index > total) throw new Error('Use --shard=K/N with 1 <= K <= N.')
  files = allFiles.filter((_, i) => i % total === index - 1)
} else if (args.length > 0) {
  throw new Error('To target individual tests use node --test.')
}

process.exitCode = 1
let failed = false
const remaining = new Set(files)
const stop = new AbortController()
function abort() {
  failed = true
  process.exitCode = 1
  stop.abort()
}
process.on('SIGINT', abort)
process.on('SIGTERM', abort)
const concurrency = Math.min(15, Math.max(4, availableParallelism() * 2))
const tests = run({ files, concurrency, isolation: 'process', signal: stop.signal })
// The spec reporter buffers behind slow files. Preserve the failing file
// even if the outer check kills the process group before the full report.
tests.on('test:complete', ({ file, name, details }) => {
  if (!details.passed) console.error('Failed:', file, name)
})
tests.on('test:fail', () => {
  failed = true
})
tests.on('test:interrupted', () => {
  failed = true
})
tests.on('test:summary', ({ file, counts, success }) => {
  if (!success) failed = true
  if (file) {
    remaining.delete(resolve(file))
    return
  }
  if (remaining.size) console.error('No test summary for:', ...remaining)
  if (!failed && remaining.size === 0 && counts.tests > 0 && !counts.failed && !counts.cancelled)
    process.exitCode = 0
})
tests.compose(spec).pipe(process.stdout)
