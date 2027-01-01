import { readFile } from 'node:fs/promises'
import {
  checked,
  name,
  object,
  rows,
  transaction,
  toolResultBytes,
  Type,
  uuid,
  type Pool,
  type Static,
  type Tx,
} from '@dipper/kernel'
import type { Message, ModelReply } from '@dipper/model'

export async function migrateConversations(pool: Pool) {
  const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8')
  await transaction(pool, async (tx) => {
    await tx.query(sql)
  })
}

export const optionalText = Type.Union([Type.String(), Type.Null()])
export const optionalId = Type.Union([uuid, Type.Null()])
const state = Type.Union(
  ['running', 'waiting', 'answered', 'failed', 'stopped'].map((s) => Type.Literal(s)),
)
const text = Type.String()
const integer = Type.Integer({ minimum: 0 })
const link = object({ conversation: uuid })
const input = object({ message: text, timestamp: integer })
const room = object({
  id: uuid,
  owner: name,
  agent: name,
  provider: name,
  model: text,
  access_stamp: text,
  closed: Type.Boolean(),
  tools: text,
  system_prompt: text,
  instructions: text,
})
const job = object({
  turn: uuid,
  conversation: uuid,
  state,
  reason: optionalText,
  waiting: Type.Array(uuid),
  trace: uuid,
})
export type Room = Static<typeof room>
export type Turn = Static<typeof job>
export const active = (turn: Turn) => turn.state === 'running' || turn.state === 'waiting'

// Always lock in this order: workspace, conversation, then work it invokes.
// Even two messages from different terminals share a single ordering.
export async function findRoom(tx: Tx, id: string) {
  const [found] = await rows(
    tx,
    room,
    `select id,owner,agent,provider,model,access_stamp,tools,system_prompt,instructions,closed
 from conversation where id=$1 for update`,
    [id],
  )
  return found
}

export async function turnRoom(tx: Tx, turn: string) {
  const [ref] = await rows(tx, link, 'select conversation from conversation_turn where id=$1', [
    turn,
  ])
  return ref && findRoom(tx, ref.conversation)
}

export const selectTurn =
  'select id as turn,conversation,state,reason,waiting,trace from conversation_turn'
export async function currentTurn(tx: Tx, conversation: string) {
  const [turn] = await rows(
    tx,
    job,
    selectTurn + ' where conversation=$1 order by position desc limit 1',
    [conversation],
  )
  if (!turn) throw new Error('Missing turn')
  return turn
}

const item = object({ turn: uuid, kind: text, content: text, run: optionalId })
const messageCall = object({ id: text, name: text, args: Type.Unknown() })
const replySchema = object({
  text,
  calls: Type.Array(messageCall),
  native: text,
  provider: text,
  model: text,
  usage: object({
    input: integer,
    cached: integer,
    output: integer,
    cost: Type.Union([Type.Number({ minimum: 0 }), Type.Null()]),
  }),
})
const messageSchema = Type.Union([
  object({ role: Type.Literal('user'), text, timestamp: integer }),
  object({ role: Type.Literal('assistant'), reply: replySchema }),
  object({
    role: Type.Literal('tool'),
    name: text,
    call: text,
    result: text,
    error: Type.Boolean(),
    timestamp: integer,
  }),
])
export function checkedReply(reply: ModelReply) {
  return checked(replySchema, reply)
}

export async function history(tx: Tx, conversation: string) {
  const messages = await rows(
    tx,
    item,
    `select m.turn,m.kind,m.content,m.run from conversation_message m
 join conversation_turn t on t.id=m.turn where t.conversation=$1 order by m.position`,
    [conversation],
  )
  return messages.map(({ turn, kind, content, run }) => ({
    turn,
    kind,
    run,
    message: checked(messageSchema, JSON.parse(content)),
  }))
}

export async function append(
  tx: Tx,
  turn: string,
  kind: 'person' | 'update' | 'assistant' | 'tool',
  message: Message,
  run?: string | null,
) {
  await tx.query('insert into conversation_message(turn,kind,content,run) values($1,$2,$3,$4)', [
    turn,
    kind,
    JSON.stringify(checked(messageSchema, message)),
    run ?? null,
  ])
}

export function pending(tx: Tx, turn: string) {
  return rows(
    tx,
    input,
    `select message,floor(extract(epoch from sent_at)*1000)::float8 as timestamp from conversation_input
 where turn=$1 order by position`,
    [turn],
  )
}

export async function flushInputs(tx: Tx, turn: string) {
  for (const { message, timestamp } of await pending(tx, turn)) {
    await append(tx, turn, 'person', { role: 'user', text: message, timestamp })
  }
  await tx.query('delete from conversation_input where turn=$1', [turn])
}

export const planned = object({ id: uuid, tool: text, provider_id: text, arguments: text })
export type Planned = Static<typeof planned>
export function unsent(tx: Tx, id: string) {
  return rows(
    tx,
    planned,
    `select id,tool,provider_id,arguments from conversation_tool
  where turn=$1 and outcome is null order by position`,
    [id],
  )
}

export async function result(
  tx: Tx,
  turn: string,
  tool: Planned,
  answer: {
    outcome: string
    value: unknown
    elapsed?: number
    trace?: string
    run?: string
  },
) {
  const { outcome, value, trace, run, elapsed } = answer
  await tx.query(
    'update conversation_tool set outcome=$2,trace=$3,run=$4,elapsed_ms=$5 where id=$1',
    [tool.id, outcome, trace ?? null, run ?? null, elapsed ?? null],
  )
  const serialized = JSON.stringify(value)
  const result =
    Buffer.byteLength(serialized) <= toolResultBytes
      ? serialized
      : JSON.stringify({
          truncated: true,
          ok: outcome === 'ok',
          trace,
          run,
          message: 'Result too large. Request a narrower result. Do not repeat a write.',
        })
  await append(
    tx,
    turn,
    'tool',
    {
      role: 'tool',
      name: tool.tool,
      call: tool.provider_id,
      result,
      error: outcome !== 'ok',
      timestamp: Date.now(),
    },
    run,
  )
}

export async function skip(tx: Tx, turn: string, reason: string) {
  for (const tool of await unsent(tx, turn))
    await result(tx, turn, tool, { outcome: reason, value: { ok: false, code: reason } })
}

export async function signal(tx: Tx, id: string, kind: 'start' | 'wake' | 'completion') {
  await tx.query('insert into turn_signal(turn,kind) values($1,$2)', [id, kind])
}

export async function finish(
  tx: Tx,
  turn: string,
  state: 'answered' | 'failed' | 'stopped',
  reason: string | null = null,
) {
  await skip(tx, turn, reason ?? state)
  await flushInputs(tx, turn)
  await tx.query(
    `update conversation_turn set state=$2,reason=$3,ended_at=clock_timestamp(),waiting='{}' where id=$1`,
    [turn, state, reason],
  )
  await tx.query(
    `update model_call set state=$2,partial='""',ended_at=clock_timestamp() where turn=$1 and ended_at is null`,
    [turn, reason ?? state],
  )
  return { done: true } as const
}
