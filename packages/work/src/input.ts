import { randomUUID } from 'node:crypto'
import {
  name,
  object,
  one,
  operation,
  Refusal,
  requireAccess,
  rows,
  Type,
  uuid,
  type Call,
  type Static,
  type Tx,
} from '@dipper/kernel'
import { inputStep, lifetime, validateInput, values } from './definition.ts'
import { seesSource } from './record-source.ts'
import { authorizeAction, type Resources } from './action-authority.ts'
import {
  findRun,
  inputRow,
  maybeText,
  now,
  owner,
  recordEvent,
  wake,
  type InputRow,
  type Run,
} from './store.ts'

const runRef = object({ run: uuid })
const expiry = object({ wakeAt: Type.Integer() })

// Called with the run locked. An answer writes a step output and queues a
// wake in the same transaction. There is no approval in this state machine.
export async function awaitInformation(
  tx: Tx,
  run: Run,
  trace: string,
  revision: string,
  prompt: Static<typeof inputStep>,
) {
  const waiting = run.information
  if (waiting) {
    if (waiting.state !== 'pending') return { reason: 'input_closed' }
    if (waiting.expires > (await now(tx))) return { wakeAt: waiting.expires }
    await tx.query("update input_request set state='expired' where id=$1", [waiting.id])
    return { reason: 'input_expired' }
  }
  const id = randomUUID()
  const deadline = await one(
    tx,
    expiry,
    `insert into input_request(id,run,recipient,expires_at)
 values ($1,$2,$3,least(clock_timestamp()+$4*interval '1 second',
    (select expires_at from agent_grant where id=$5)))
 returning floor(extract(epoch from expires_at)*1000)::float8 as "wakeAt"`,
    [id, run.id, prompt.input.from, lifetime(prompt.input.expires_in), run.agent_grant],
  )
  await tx.query("update run set state='waiting',reason='input',held_by=null where id=$1", [run.id])
  await recordEvent(tx, run, trace, revision, 'pending', 'input/' + id)
  return deadline
}

export const inputItem = object({
  request: inputRow,
  owner,
  agent: maybeText,
  function: name,
  action: Type.String(),
  connection: Type.String(),
  account: name,
  prompt: inputStep,
})

// A recipient gets the question and destination, not the initial request
// or other people's answers. The prompt never interpolates workspace data.
function routed(call: Call, run: Run, request: InputRow) {
  const { person, workspace } = call
  const { recipient } = request
  const target = 'function/' + run.intent.function
  return (
    (recipient === 'person/' + person || workspace.inGroup(person, recipient)) &&
    seesSource(call, run.intent.row?.dataset) &&
    workspace.allows(person, 'input.answer', target) &&
    !workspace.policies('input.answer', target).length
  )
}

async function eligible(
  { tx, workspace, trace }: Call,
  run: Run,
  resources: Resources,
  lockRecord: boolean,
) {
  if (
    run.canceled ||
    run.authority_lost ||
    run.access_ended ||
    run.action_state !== 'ready' ||
    run.reason !== 'input'
  )
    return false
  try {
    await authorizeAction(tx, run, workspace, resources, trace, lockRecord)
    return true
  } catch (error) {
    if (error instanceof Refusal) return false
    throw error
  }
}

function describe(run: Run, request: InputRow, prompt: Static<typeof inputStep>) {
  const { action, connection, account } = run.intent
  return {
    request,
    owner: run.owner,
    agent: run.agent,
    function: run.intent.function,
    action,
    connection,
    account,
    prompt,
  }
}

export async function inputInbox(call: Call, limit: number, skip: number, resources: Resources) {
  const { tx, workspace, person } = call
  const requests = await rows(
    tx,
    runRef,
    `select run from input_request
   where recipient=any($1) and state='pending' and expires_at>clock_timestamp() order by created_at,id`,
    [['person/' + person, ...workspace.groups(person)]],
  )
  const items = []
  for (const { run: id } of requests) {
    const run = await findRun(tx, id)
    const request = run?.information
    if (
      !run?.intent.prompt ||
      request?.state !== 'pending' ||
      !routed(call, run, request) ||
      !(await eligible(call, run, resources, false))
    )
      continue
    if (skip > 0) {
      skip--
      continue
    }
    items.push(describe(run, request, run.intent.prompt))
    if (items.length === limit) break
  }
  return items
}

export const answerInput = (resources: Resources) =>
  operation({
    name: 'input.answer',
    description:
      'Supply requested information as a person. This may resume an external action. Never submit credentials.',
    effect: 'external',
    input: object({ id: uuid, answer: values }),
    output: runRef,
    async authorize(call, { id, answer }) {
      const [ref] = await rows(call.tx, runRef, 'select run from input_request where id=$1', [id])
      requireAccess(!!ref)
      const run = await findRun(call.tx, ref.run, true)
      const entry = run?.information
      requireAccess(
        !!run && !!run.intent.prompt && !!entry && entry.id === id && routed(call, run, entry),
      )
      const prompt = run.intent.prompt
      validateInput(prompt.input.schema, answer)
      // Reauthorize a receipt, but never challenge another group member
      // with the contents of a response someone else already supplied.
      const open =
        entry.state === 'pending' &&
        entry.expires > (await now(call.tx)) &&
        (await eligible(call, run, resources, true))
      return {
        target: 'input/' + id,
        run: run.id,
        details: open ? describe(run, entry, prompt) : undefined,
      }
    },
    decision(_call, { answer }, { details }) {
      if (!details) throw new Refusal('stale')
      return {
        ...details,
        answer,
        notice:
          'Data, not approval. Run readers, including authorized agents, may see your reply. These fields will go to the named destination if the action proceeds. Do not enter secrets.',
      }
    },
    async execute(call, { id, answer }, { run }) {
      // Compare and store the same instant, even if the deadline passes as
      // this statement runs. Only the first valid answer can add a wake.
      const updated = await call.tx.query(
        `
     update input_request set state='answered',answer=$2,responder=$3,answered_at=received.at
     from (select clock_timestamp() as at) received
     where id=$1 and state='pending' and expires_at>received.at`,
        [id, answer, call.person],
      )
      if (updated.rowCount !== 1) throw new Refusal('stale')
      await wake(call.tx, run)
      return { run }
    },
  })
