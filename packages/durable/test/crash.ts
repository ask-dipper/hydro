// Run by durable.test.ts. Dies after the run or turn saves its work and before DBOS records the step.
import pg from 'pg'
import { type Advance, launch } from '../src/index.ts'

const url = process.env['TEST_DATABASE_URL'] ?? ''
const id = process.argv[2] ?? ''
const db = new pg.Client({ connectionString: url })
await db.connect()
const die: Advance = async (run) => {
  await db.query('insert into calls (run) values ($1)', [run])
  process.kill(process.pid, 'SIGKILL')
  return { done: true }
}
const durable = await launch(url, die, die)
await (process.argv[3] === 'turn' ? durable.startTurn(id) : durable.start(id))
