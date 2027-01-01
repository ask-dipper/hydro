import { parseArgs } from 'node:util'
import { connect, DEFAULT_URL, reset } from './db.ts'
import { createKernel, Refused, type Action, type RunStatus } from './kernel.ts'
import { crashPoints } from './crash.ts'

const help = `Refund prototype. No real money, accounts or sign-in.

Terminal 1   pnpm refund shop                     the fake shop
Terminal 2   pnpm refund serve [--crash-at POINT] our server
Terminal 3:
  request --order 1042 --amount 180 [--as maya] [--connection shop_basic]
  list | show RUN | shop-count
  approve RUN | reject RUN        [--as sam]
  cancel RUN | rerun RUN          [--as maya]
  again RUN yes|no                [--as maya]   answer "this already happened, do it again?"
  settle RUN happened|did-not-happen --evidence "..." [--as sam]
  suspend PERSON | restore PERSON | point CONNECTION ACCOUNT
  reset                           wipe everything (stop the server first)

People:       maya, leo (support)   sam (finance)   olga (operations)
Connections:  shop_basic (sending twice refunds twice)   shop_safe (recognizes a repeat)
Over $100 needs approval from finance.
Crash points: ${crashPoints.join(', ')}`

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    as: { type: 'string' }, order: { type: 'string' }, amount: { type: 'string' },
    connection: { type: 'string', default: 'shop_basic' }, evidence: { type: 'string', default: '' },
    'crash-at': { type: 'string' },
  },
})
const [command, target = '', answer = ''] = positionals
process.env.SHOP_STATE ??= `${import.meta.dirname}/../.state/shop.json`
const shopUrl = process.env.SHOP_URL ?? 'http://127.0.0.1:55433'

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`
function cents(text = ''): number {
  if (!/^\d+(\.\d{1,2})?$/.test(text)) throw new Refused('Give an amount such as --amount 180 or --amount 49.99')
  const [whole, part = ''] = text.split('.')
  return Number(whole) * 100 + Number(part.padEnd(2, '0'))
}
function oneOf(text: string, yes: string, no: string): boolean {
  if (text !== yes && text !== no) throw new Refused(`Say ${yes} or ${no}`)
  return text === yes
}
function next(a: Action & { status: RunStatus }): string {
  if (a.state === 'unknown') return `Check the shop, then: settle ${a.run} happened|did-not-happen --evidence "..."`
  switch (a.waiting_on?.for) {
    case 'approval': return `Waiting for ${a.waiting_on.group} to approve`
    case 'earlier_attempt': return `Held: an identical refund (${a.waiting_on.record}) is in progress or uncertain`
    case 'repeat_decision': return `This refund already happened. Do it again? again ${a.run} yes|no`
    default: return a.reason ?? (a.status === 'queued' ? 'Ready for the server to pick up' : '')
  }
}

async function main() {
  if (!command || command === 'help') return console.log(help)
  if (command === 'shop') return void await import('./shop.ts')
  if (command === 'serve') {
    const at = o['crash-at']
    if (at && !(crashPoints as readonly string[]).includes(at)) throw new Refused(`Crash points: ${crashPoints.join(', ')}`)
    if (at) process.env.CRASH_AT = at
    return void await import('./server.ts')
  }

  const pool = connect(process.env.DATABASE_URL ?? DEFAULT_URL)
  const kernel = createKernel(pool)
  try {
    if (command !== 'reset' && !(await pool.query(`select to_regclass('public.action_record') t`)).rows[0].t) {
      throw new Refused('The database is empty. Run: pnpm refund reset')
    }
    const requester = o.as ?? 'maya', finance = o.as ?? 'sam'
    let run = target
    switch (command) {
      case 'reset':
        await reset(pool)
        await fetch(`${shopUrl}/_control`, { method: 'POST', body: '{"wipe":true}' })
          .catch(() => console.log('The shop is not running, so its old count was kept.'))
        return console.log('Ready.')
      case 'list':
        return console.table((await kernel.list()).map((a) => ({
          run: a.run, order: a.input.order, amount: dollars(a.input.cents), shop: a.connection, status: a.status, next: next(a),
        })))
      case 'shop-count': {
        const { refunds } = await (await fetch(`${shopUrl}/_refunds`)).json() as { refunds: { order: string; cents: number }[] }
        console.log(`The shop has paid out ${refunds.length} refund(s)`)
        return refunds.length ? console.table(refunds) : undefined
      }
      case 'request': run = await kernel.request(requester, o.connection, { order: o.order ?? '', cents: cents(o.amount) }); break
      case 'rerun': run = await kernel.rerun(requester, target); break
      case 'cancel': await kernel.cancel(requester, target); break
      case 'approve': case 'reject': await kernel.decideApproval(finance, target, command === 'approve'); break
      case 'again': await kernel.answerRepeat(requester, target, oneOf(answer, 'yes', 'no')); break
      case 'settle': await kernel.settle(finance, target, oneOf(answer, 'happened', 'did-not-happen'), o.evidence); break
      case 'suspend': case 'restore':
        await kernel.changeAuthority('admin', 'update person set active=$2 where name=$1', [target, command === 'restore'])
        return console.log('Done.')
      case 'point':
        await kernel.changeAuthority('admin', 'update connection set account=$2 where name=$1', [target, answer])
        return console.log('Done.')
      case 'show': break
      default: throw new Refused(`There is no command "${command}". Try: pnpm refund help`)
    }
    if (command !== 'show') await new Promise((r) => setTimeout(r, 400)) // let a running server react
    const a = await kernel.get(run)
    console.log(`${a.run}  ${dollars(a.input.cents)} on order ${a.input.order}  →  ${a.status}\n${next(a)}\n`)
    for (const e of await kernel.history(run)) {
      console.log(`  ${e.at.toLocaleTimeString()}  ${e.who.padEnd(9)} ${e.what.padEnd(16)} ${JSON.stringify(e.detail)}`)
    }
  } finally {
    await pool.end()
  }
}

main().catch((e) => {
  console.error(e instanceof Refused ? e.message : e)
  process.exitCode = 1
})
