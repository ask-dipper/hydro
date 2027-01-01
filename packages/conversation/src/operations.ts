import { randomUUID } from 'node:crypto'
import {
  checked,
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
  type Operation,
  type Tx,
} from '@dipper/kernel'
import { currentModel, instructions, open, setup, type Models } from './access.ts'
import {
  active,
  currentTurn,
  finish,
  history,
  optionalId,
  optionalText,
  pending,
  signal,
  type Room,
} from './store.ts'

const countInputs = object({ messages: Type.Integer() })
const partial = object({ partial: Type.String() })
const text = Type.String()
const job = object({ conversation: uuid, state: Type.String(), reason: optionalText, trace: uuid })
const sent = object({ conversation: uuid, turn: uuid })
// Corrections reuse the turn. A client that needs to recognize one
// submission, including among identical messages, asks for its ordinal.
const include_position = Type.Optional(Type.Literal(true))
const submission = object({
  ...sent.properties,
  position: Type.Optional(Type.Integer({ minimum: 1, maximum: 64 })),
})
const reference = object({ conversation: uuid })
const message = Type.String({ maxLength: 8192, pattern: '^(?=[\\s\\S]*\\S)[^\\u0000]+$' })
const target = (id: string) => 'conversation/' + id

// A new message during a turn corrects that turn, not a second copy of its work.
async function send(
  call: Call,
  id: string,
  input: { message: string; include_position?: boolean },
  activeTurn?: string,
) {
  const { tx, trace } = call
  const count = await one(
    tx,
    countInputs,
    `select (count(*)+(select count(*) from conversation_input i join conversation_turn t on t.id=i.turn where t.conversation=$1))::int as messages
 from conversation_message m join conversation_turn t on t.id=m.turn where t.conversation=$1 and m.kind='person'`,
    [id],
  )
  if (count.messages >= 64) throw new Refusal('limit_reached')
  const turn = activeTurn ?? randomUUID()
  if (!activeTurn) {
    // Serialize slot claims by owner without locking unrelated conversations.
    await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 71))', [call.person])
    const busy = await tx.query(
      `select 1 from conversation_turn t join conversation c on c.id=t.conversation
  where c.owner=$1 and t.state in ('running','waiting') limit 2`,
      [call.person],
    )
    if (busy.rowCount === 2) throw new Refusal('turn_slots')
    await tx.query('insert into conversation_turn(id,conversation,trace) values($1,$2,$3)', [
      turn,
      id,
      trace,
    ])
  }
  // A watcher must not mistake the just-interrupted wait for a new one.
  if (activeTurn) await tx.query("update conversation_turn set state='running' where id=$1", [turn])
  await tx.query('insert into conversation_input(turn,message) values($1,$2)', [
    turn,
    input.message,
  ])
  await signal(tx, turn, activeTurn ? 'wake' : 'start')
  return { conversation: id, turn, ...(input.include_position && { position: count.messages + 1 }) }
}

// Use only the tool's authenticated receipt for links. A model can put
// any identifier in its own prose, even for an operation that was refused.
const proposed = Type.Object({ ok: Type.Literal(true), result: object({ change: uuid }) })
const planned = Type.Object({
  ok: Type.Literal(true),
  trace: uuid,
  result: Type.Object({ request: uuid, private: Type.Literal(true) }),
})
const event = object({
  turn: uuid,
  private_request: Type.Optional(uuid),
  change: Type.Optional(uuid),
  kind: Type.String(),
  text: Type.String(),
  run: Type.Optional(uuid),
})
const view = object({
  ...sent.properties,
  owner: name,
  agent: name,
  state: Type.String(),
  reason: optionalText,
  events: Type.Array(event),
  partial: Type.String(),
  waiting: Type.Array(uuid),
})

async function inspect(tx: Tx, room: Room) {
  const { turn, state, reason, waiting } = await currentTurn(tx, room.id)
  const events = (await history(tx, room.id)).map(({ turn, kind, run, message }) => {
    const text =
      message.role === 'user'
        ? message.text
        : message.role === 'assistant'
          ? message.reply.text
          : message.name + (message.error ? ' refused' : ' completed')
    const draft =
      message.role === 'tool' &&
      !message.error &&
      ['change_propose', 'query_propose'].includes(message.name)
        ? checked(proposed, JSON.parse(message.result)).result
        : undefined
    const report =
      message.role === 'tool' && !message.error && message.name === 'warehouse_plan'
        ? checked(planned, JSON.parse(message.result))
        : undefined
    return {
      turn,
      kind,
      text,
      ...(run && { run }),
      ...draft,
      ...(report && report.trace === report.result.request && { private_request: report.trace }),
    }
  })
  const inputs = await pending(tx, turn)
  events.push(...inputs.map(({ message }) => ({ turn, kind: 'person', text: message })))
  const [stream] = await rows(
    tx,
    partial,
    'select partial from model_call where turn=$1 and ended_at is null',
    [turn],
  )
  return {
    owner: room.owner,
    agent: room.agent,
    conversation: room.id,
    turn,
    state,
    reason,
    waiting,
    events,
    partial: stream && !inputs.length ? checked(text, JSON.parse(stream.partial)) : '',
  }
}

const nullableNumber = Type.Union([Type.Number(), Type.Null()])
const usage = object({
  id: uuid,
  state: Type.String(),
  latency_ms: nullableNumber,
  input_bytes: Type.Integer(),
  input_tokens: nullableNumber,
  cached_tokens: nullableNumber,
  output_tokens: nullableNumber,
  estimated_usd: nullableNumber,
})
const invoked = object({
  id: uuid,
  tool: Type.String(),
  outcome: optionalText,
  trace: optionalId,
  run: optionalId,
  elapsed_ms: nullableNumber,
})
const trace = operation({
  name: 'turn.trace',
  effect: 'read',
  input: object({ turn: uuid }),
  output: object({
    ...sent.properties,
    owner: name,
    agent: name,
    provider: name,
    model: Type.String(),
    state: Type.String(),
    reason: optionalText,
    trace: uuid,
    calls: Type.Array(usage),
    tools: Type.Array(invoked),
  }),
  async authorize(call, { turn }) {
    const [row] = await rows(
      call.tx,
      job,
      'select conversation,state,reason,trace from conversation_turn where id=$1',
      [turn],
    )
    requireAccess(row !== undefined)
    const room = await open(call, row.conversation)
    return { target: 'turn/' + turn, room, row }
  },
  async execute({ tx }, { turn }, { room, row }) {
    const calls = await rows(
      tx,
      usage,
      `select id,state,extract(epoch from ended_at-started_at)::float8*1000 as latency_ms,
     input_bytes,input_tokens,cached_tokens,output_tokens,estimated_usd from model_call where turn=$1 order by started_at,id`,
      [turn],
    )
    const tools = await rows(
      tx,
      invoked,
      `select id,tool,outcome,trace,run,elapsed_ms from conversation_tool where turn=$1 order by position`,
      [turn],
    )
    const { owner, agent, provider, model } = room
    return { turn, ...row, owner, agent, provider, model, calls, tools }
  },
})

const show = operation({
  name: 'conversation.show',
  effect: 'read',
  input: reference,
  output: view,
  async authorize(call, { conversation }) {
    return { target: target(conversation), room: await open(call, conversation) }
  },
  execute: ({ tx }, _input, { room }) => inspect(tx, room),
})
const stop = operation({
  name: 'conversation.stop',
  effect: 'write',
  input: sent,
  output: sent,
  async authorize({ tx, person }, { conversation, turn }) {
    // Losing access to the transcript must not strand a running turn.
    const result = await tx.query(
      `select 1 from conversation c join conversation_turn t on t.conversation=c.id
    where c.id=$1 and c.owner=$2 and t.id=$3 for update of c`,
      [conversation, person, turn],
    )
    requireAccess(result.rowCount === 1)
    return { target: target(conversation) }
  },
  async execute({ tx }, input) {
    const turn = await currentTurn(tx, input.conversation)
    if (turn.turn !== input.turn || !active(turn)) throw new Refusal('stale')
    await finish(tx, input.turn, 'stopped')
    await signal(tx, input.turn, 'wake')
    return input
  },
})

const list = operation({
  name: 'conversation.list',
  effect: 'read',
  input: object({}),
  output: Type.Array(object({ ...sent.properties, agent: name, state: Type.String() })),
  authorize: ({ person }) => ({ target: 'person/' + person }),
  execute: ({ tx, person }) =>
    rows(
      tx,
      object({ ...sent.properties, agent: name, state: Type.String() }),
      `select c.id as conversation,t.id as turn,c.agent,t.state from conversation c cross join lateral
 (select id,state,position from conversation_turn where conversation=c.id order by position desc limit 1)t
 where c.owner=$1 order by t.position desc limit 100`,
      [person],
    ),
})

export function chatOperations(operations: readonly Operation[], available: Models) {
  const start = operation({
    name: 'conversation.start',
    effect: 'external',
    input: object({ agent: name, message, include_position }),
    output: submission,
    async authorize(call, { agent }) {
      const plan = await setup(call, agent, operations, available)
      return { target: 'agent/' + agent, ...plan }
    },
    async execute(call, input, plan) {
      const id = randomUUID()
      await call.tx.query(
        `insert into conversation(id,owner,agent,provider,model,access_stamp,tools,system_prompt,instructions)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          id,
          call.person,
          input.agent,
          plan.model.provider,
          plan.model.model,
          plan.access,
          JSON.stringify(plan.tools),
          instructions + plan.instructions,
          plan.instructions,
        ],
      )
      return send(call, id, input)
    },
  })
  const follow = operation({
    name: 'conversation.message',
    effect: 'external',
    input: object({ ...reference.properties, message, include_position }),
    output: submission,
    async authorize(call, { conversation }) {
      const room = await open(call, conversation)
      currentModel(call.workspace, room, available)
      if (call.workspace.policies('conversation.send', 'agent/' + room.agent).length)
        throw new Refusal('blocked')
      return { target: target(room.id) }
    },
    async execute(call, input) {
      const { conversation } = input
      const turn = await currentTurn(call.tx, conversation)
      return send(call, conversation, input, active(turn) ? turn.turn : undefined)
    },
  })
  return [start, follow, show, stop, list, trace]
}
