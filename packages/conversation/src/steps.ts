import { randomUUID } from 'node:crypto'
import {
  audit,
  attribution,
  checked,
  currentWorkspace,
  object,
  one,
  Refusal,
  registry,
  rows,
  toolName,
  transaction,
  Type,
  uuid,
  type Operation,
  type Pool,
  type Tx,
  type Workspace,
} from '@dipper/kernel'
import type { ModelRequest, ModelReply, Model } from '@dipper/model'
import { canContinue, currentModel, savedTools, type Models } from './access.ts'
import {
  active,
  append,
  checkedReply,
  currentTurn,
  finish,
  flushInputs,
  history,
  pending,
  result,
  signal,
  skip,
  turnRoom,
  unsent,
  type Planned,
  type Room,
  type Turn,
} from './store.ts'

const again = { done: false, wakeAt: 0 } as const
const waiting = { done: false } as const
const done = { done: true } as const
type Progress = typeof done | typeof again | typeof waiting
export interface Generation {
  request: ModelRequest
  model: Model
  turn: string
  attempt: string
}
// An outside read the model asked for, to run after the step's locks are released.
export interface Lookup {
  lookup: Planned
  op: Operation
  room: Room
  turn: string
}

const now = () => Date.now()
const identity = (room: Room) => ({ agent: room.agent, person: room.owner, grant: null })
const note = (text: string) => ({ role: 'user' as const, text, timestamp: now() })

async function event(
  tx: Tx,
  room: Room,
  turn: string,
  revision: string,
  trace: string,
  outcome: string,
) {
  await audit(
    tx,
    {
      ...attribution(room.owner, room.agent),
      trace,
      operation: 'turn.generate',
      target: 'turn/' + turn,
      revision,
      run: null,
    },
    outcome,
  )
}

const runResult = object({ run: uuid })
const modelRef = object({ id: uuid })
const plannedTools = object({ tools: Type.Integer() })
const stats = object({ calls: Type.Integer(), tools: Type.Integer() })
const outcomeRow = object({ outcome: Type.String() })
const denialCodes = new Set(['forbidden', 'blocked'])
const maxConsecutiveDenials = 3
const maxTotalDenials = 6
async function begin(
  tx: Tx,
  workspace: Workspace,
  room: Room,
  turn: string,
  available: Models,
): Promise<Progress | Generation> {
  const { calls, tools } = await one(
    tx,
    stats,
    `select count(*)::int as calls,
 (select count(*)::int from conversation_tool where turn=$1) as tools from model_call where turn=$1`,
    [turn],
  )
  if (calls >= 12 || tools >= 24) return finish(tx, turn, 'failed', 'limit_reached')
  // Bound recovery after repeated permission denials so an agent cannot loop
  // indefinitely trying to talk its way around a policy or missing grant.
  const outcomes = await rows(
    tx,
    outcomeRow,
    'select outcome from conversation_tool where turn=$1 and outcome is not null order by position',
    [turn],
  )
  let consecutive = 0
  let totalDenials = 0
  for (const row of outcomes) {
    if (denialCodes.has(row.outcome)) {
      consecutive++
      totalDenials++
    } else consecutive = 0
  }
  if (consecutive >= maxConsecutiveDenials || totalDenials >= maxTotalDenials)
    return finish(tx, turn, 'failed', 'denial_limit')
  const { current, spec } = currentModel(workspace, room, available)
  if (spec.instructions !== room.instructions) {
    // Keep the initial system prompt fixed. Append the change at a clean
    // boundary, never between a tool request and its answer.
    await append(
      tx,
      turn,
      'update',
      note('Updated workspace agent instructions:\n' + spec.instructions),
    )
    await tx.query('update conversation set instructions=$2 where id=$1', [
      room.id,
      spec.instructions,
    ])
  }
  await flushInputs(tx, turn)
  const messages = (await history(tx, room.id)).map((m) => m.message)
  const request = {
    sessionId: room.id,
    system: room.system_prompt,
    tools: savedTools(room),
    messages,
  }
  const bytes = Buffer.byteLength(JSON.stringify(request))
  if (bytes > 262144) return finish(tx, turn, 'failed', 'limit_reached')
  const attempt = randomUUID()
  await tx.query('insert into model_call(id,turn,input_bytes) values($1,$2,$3)', [
    attempt,
    turn,
    bytes,
  ])
  await event(tx, room, turn, workspace.revision, attempt, 'started')
  return { attempt, turn, model: current.generate, request }
}

async function dispatch(
  tx: Tx,
  room: Room,
  turn: string,
  tool: Planned,
  op: Operation | undefined,
  invoke: ReturnType<typeof registry>,
) {
  const start = performance.now()
  // The key, caller and transaction are supplied by this step, never by
  // model-produced arguments. The registry enforces schema, rights and policy.
  const args: unknown = JSON.parse(tool.arguments)
  const reply = await invoke(identity(room), op?.name ?? 'unknown', args, {
    agentStep: tx,
    key: tool.id,
  })
  const run =
    reply.ok &&
    (op?.name === 'run.start' ||
      op?.name === 'run.rerun' ||
      op?.name === 'app.request' ||
      op?.name === 'dataset.build')
      ? checked(runResult, reply.result).run
      : undefined
  await result(tx, turn, tool, {
    value: reply,
    trace: reply.trace,
    outcome: reply.ok ? 'ok' : reply.code,
    elapsed: performance.now() - start,
    ...(run && { run }),
  })
  if (run)
    await tx.query('update conversation_turn set waiting=array_append(waiting,$2) where id=$1', [
      turn,
      run,
    ])
  return again
}

async function follow(tx: Tx, turn: Turn, corrected: boolean) {
  const work = await tx.query(
    `select 1 from run where id=any($1) and state in ('queued','running','waiting') limit 1`,
    [turn.waiting],
  )
  if (work.rowCount && !corrected) {
    if (turn.state !== 'waiting') {
      await tx.query("update conversation_turn set state='waiting' where id=$1", [turn.turn])
      await signal(tx, turn.turn, 'completion')
    }
    return waiting
  }
  const message = work.rowCount
    ? 'The person interrupted the wait. Submitted work continues until separately canceled.'
    : 'Submitted work has stopped running. Inspect each run before describing the outcome.'
  await append(tx, turn.turn, 'update', note(message))
  await tx.query("update conversation_turn set state='running',waiting='{}' where id=$1", [
    turn.turn,
  ])
  return again
}

// The registry runs both halves of the read and holds these locks only while it
// decides or saves. Nothing is saved when the turn has moved on: the next step
// sees the correction, stop or lost access itself. If the server dies first, the
// tool is still unsent and the read runs again.
export function reader(pool: Pool, operations: readonly Operation[], available: Models) {
  const invoke = registry(pool, operations)
  return async ({ lookup: tool, op, room, turn }: Lookup) => {
    const start = performance.now()
    const args: unknown = JSON.parse(tool.arguments)
    let settled = false
    await invoke(identity(room), op.name, args, {
      agentRead: {
        async current(tx, workspace) {
          settled = false
          try {
            const current = await turnRoom(tx, turn)
            if (!current) throw new Refusal('stale')
            const latest = await currentTurn(tx, current.id)
            const [next] = await unsent(tx, turn)
            if (latest.turn !== turn || !active(latest) || next?.id !== tool.id)
              throw new Refusal('stale')
            const problem = await authorize(tx, workspace, current, available)
            if (problem) throw new Refusal(problem)
            if ((await pending(tx, turn)).length) throw new Refusal('stale')
          } catch (error) {
            settled = error instanceof Refusal
            throw error
          }
        },
        async deliver(tx, reply) {
          await result(tx, turn, tool, {
            value: reply,
            trace: reply.trace,
            outcome: reply.ok ? 'ok' : reply.code,
            elapsed: performance.now() - start,
          })
          settled = true
        },
      },
    })
    // The answer could not be saved. Let the workflow wait before it tries again.
    if (!settled) throw new Error('Could not save the answer')
    return again
  }
}

async function authorize(tx: Tx, workspace: Workspace, room: Room, available: Models) {
  try {
    await canContinue(tx, workspace, room)
    currentModel(workspace, room, available)
    return null
  } catch (error) {
    if (error instanceof Refusal) return error.code
    throw error
  }
}

// Each call is one durable step. There is no model content in the progress
// value that DBOS stores. A tool answer becomes history with its own receipt.
export function planner(pool: Pool, operations: readonly Operation[], available: Models) {
  const invoke = registry(pool, operations)
  return async (id: string) =>
    transaction(pool, async (tx): Promise<Progress | Generation | Lookup> => {
      const workspace = await currentWorkspace(tx)
      const room = await turnRoom(tx, id)
      if (!room) return done
      const turn = await currentTurn(tx, room.id)
      if (turn.turn !== id || !active(turn)) return done
      // Only one workflow runs for a turn. A previous attempt without a saved
      // answer means the server died. Its charge is unknown, not zero.
      const interrupted = await rows(
        tx,
        modelRef,
        `update model_call set state='interrupted',partial='""',
  ended_at=clock_timestamp() where turn=$1 and ended_at is null returning id`,
        [id],
      )
      for (const prior of interrupted)
        await event(tx, room, id, workspace.revision, prior.id, 'interrupted')
      const problem = await authorize(tx, workspace, room, available)
      if (problem) return finish(tx, id, 'failed', problem)
      const corrected = (await pending(tx, id)).length > 0
      const [tool] = await unsent(tx, id)
      if (tool) {
        if (!corrected) {
          const op = operations.find((o) => toolName(o.name) === tool.tool)
          if (op?.outsideRead) return { lookup: tool, op, room, turn: id }
          return dispatch(tx, room, id, tool, op, invoke)
        }
        await skip(tx, id, 'superseded')
      }
      if (turn.waiting.length) return follow(tx, turn, corrected)
      return begin(tx, workspace, room, id, available)
    })
}

export type Answer = { reply: ModelReply } | { error: string; usage: ModelReply['usage'] | null }

function validate(reply: ModelReply) {
  if (Buffer.byteLength(JSON.stringify(reply)) > 131072 || reply.calls.length > 8)
    return 'limit_reached'
  if (
    // Responses pairs the provider call ID with the message item ID.
    // Only the former identifies the request the provider expects answered.
    new Set(reply.calls.map((call) => call.id.split('|', 1)[0])).size !== reply.calls.length ||
    reply.calls.some(
      (call) =>
        !/^[A-Za-z0-9_.:-]{1,256}([|][A-Za-z0-9_.:-]{1,256})?$/.test(call.id) ||
        !/^[A-Za-z0-9_-]{1,96}$/.test(call.name),
    )
  )
    return 'invalid'
  try {
    checkedReply(reply)
  } catch {
    return 'invalid'
  }
  return null
}

export async function complete(pool: Pool, generation: Generation, answer: Answer) {
  const { attempt, turn } = generation
  return transaction(pool, async (tx) => {
    const workspace = await currentWorkspace(tx)
    const room = await turnRoom(tx, turn)
    if (!room) return done
    const latest = await currentTurn(tx, room.id)
    const stopped = latest.turn !== turn || !active(latest)
    const problem = stopped ? 'stopped' : 'error' in answer ? answer.error : validate(answer.reply)
    const superseded = !stopped && (await pending(tx, turn)).length > 0
    const usage = 'reply' in answer ? answer.reply.usage : answer.usage
    const state = problem ?? (superseded ? 'superseded' : 'answered')
    const saved = await tx.query(
      `update model_call set state=$2,ended_at=clock_timestamp(),partial='""',
   input_tokens=$3,cached_tokens=$4,output_tokens=$5,estimated_usd=$6
   where id=$1 and (ended_at is null or state='stopped')`,
      [
        attempt,
        state,
        usage?.input ?? null,
        usage?.cached ?? null,
        usage?.output ?? null,
        usage?.cost ?? null,
      ],
    )
    if (!saved.rowCount) return done
    await event(tx, room, turn, workspace.revision, attempt, state)
    if (stopped) return done
    try {
      await canContinue(tx, workspace, room)
    } catch (error) {
      if (error instanceof Refusal) return finish(tx, turn, 'failed', error.code)
      throw error
    }
    // Even a provider error on an obsolete request must not swallow a
    // correction. The failed attempt still counts toward the limit.
    if (superseded) return again
    if (problem || !('reply' in answer)) return finish(tx, turn, 'failed', problem ?? 'invalid')
    await append(tx, turn, 'assistant', { role: 'assistant', reply: answer.reply })
    if (!answer.reply.calls.length) return finish(tx, turn, 'answered')
    const { tools } = await one(
      tx,
      plannedTools,
      'select count(*)::int as tools from conversation_tool where turn=$1',
      [turn],
    )
    for (const call of answer.reply.calls) {
      await tx.query(
        `insert into conversation_tool(id,turn,tool,provider_id,arguments)
      values($1,$2,$3,$4,$5)`,
        [randomUUID(), turn, call.name, call.id, JSON.stringify(call.args ?? null)],
      )
    }
    if (tools + answer.reply.calls.length > 24) return finish(tx, turn, 'failed', 'limit_reached')
    return again
  })
}
