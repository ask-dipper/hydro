// Runs every check at once. A check that fails or goes over its time budget fails the build.
// `pnpm check` is exactly what CI runs on a pull request.
import { spawn } from 'node:child_process'

const noTest = process.argv.includes('--no-test')
const TOTAL_SECONDS = 120
const checks = [
  { name: 'format', budget: 10 },
  { name: 'lint', budget: 20 },
  { name: 'types', budget: 20 },
  { name: 'packages', budget: 5 },
  { name: 'docs', budget: 5 },
  ...(noTest ? [] : [{ name: 'test', budget: 100 }]),
]

const seconds = (since: number) => (performance.now() - since) / 1000

function run(name: string, budget: number) {
  const { promise, resolve } = Promise.withResolvers<{ problem: string; output: string }>()
  const start = performance.now()
  let output = ''
  let late = false
  // Its own process group, so a check that hangs is stopped along with everything it started.
  const child = spawn('pnpm', ['run', '--silent', name], { detached: true })
  const timer = setTimeout(() => {
    late = true
    if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
  }, budget * 1000)
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()))
  child.on('error', (error) => (output += error.message))
  child.on('close', (code) => {
    clearTimeout(timer)
    const problem = late ? `over its ${budget}s budget` : code === 0 ? '' : 'failed'
    console.log(`${problem ? '✖' : '✔'} ${name.padEnd(9)} ${seconds(start).toFixed(1)}s ${problem}`)
    resolve({ problem, output })
  })
  return promise
}

const start = performance.now()
const results = await Promise.all(
  checks.map(async ({ name, budget }) => ({ name, ...(await run(name, budget)) })),
)
const failed = results.filter((r) => r.problem)
for (const { name, output } of failed) console.log(`\n── ${name}\n${output.trim()}`)

const total = seconds(start)
const slow = total > TOTAL_SECONDS
console.log(`\n${total.toFixed(1)}s of ${TOTAL_SECONDS}s${slow ? ' ✖ over budget' : ''}`)
process.exitCode = failed.length > 0 || slow ? 1 : 0
