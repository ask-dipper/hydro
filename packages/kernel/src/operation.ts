import { randomUUID } from 'node:crypto'
import { attribution, delegate, mayCall, type Delegate, type Delegation } from './delegation.ts'
import { observe } from './diagnostic.ts'
import { type Pool, transaction, type Tx } from './db.ts'
import { Refusal, requireAccess } from './error.ts'
import { presence, type Challenge, type Proof } from './proof.ts'
import { receipt } from './receipt.ts'
import { checked, matches, type Static, type TSchema } from './schema.ts'
import { currentPerson, currentWorkspace, type Workspace } from './workspace.ts'

export interface Call {
  tx: Tx
  workspace: Workspace
  person: string
  agent?: Delegate
  trace: string
}
interface Authorized {
  target: string
  run?: string
  // Identifies the state an outside read depends on beyond the workspace, such
  // as a publication. If it changes during the read, the answer is discarded.
  readStamp?: string
}
interface Prepared extends Authorized {
  summary?: () => unknown
  execute(): Promise<unknown>
  disclosed?(call: Call, output: unknown): Promise<void>
}
// How a saved conversation runs an outside read. Its turn is the only session a
// built-in agent has, so the registry checks it in both transactions. The
// workspace is already locked. Nothing here may contact another system.
export interface AgentRead {
  // Throws a Refusal once the turn can no longer use the answer. Locks it otherwise.
  current(tx: Tx, workspace: Workspace): Promise<void>
  // Saves the final answer or refusal. Never called if the turn has moved on.
  deliver(tx: Tx, reply: Reply): Promise<void>
}
export interface Session {
  userId: string
  sessionId: string
}
export interface RequestOptions {
  // A conversation step records the exact tool answer in the transaction
  // that performs the operation. Never available over the wire or to reads
  // that go outside the transaction.
  agentStep?: Tx
  // The equivalent for an outside read. Never available over the wire.
  agentRead?: AgentRead
  limit?: string
  stillSignedIn?(tx: Tx): Promise<boolean>
  key?: string
  proof?: Proof
}
export interface Operation {
  name: string
  description?: string
  effect: 'read' | 'write' | 'external'
  input: TSchema
  output: TSchema
  human: boolean
  delegation?: 'operation' | 'function'
  exclusive?: true
  outsideRead?: true
  prepare(call: Call, input: unknown): Promise<Prepared>
}

// Erase each operation's type only after pairing its schemas with its implementation.
export function operation<I extends TSchema, O extends TSchema, Plan extends Authorized>(spec: {
  name: string
  description?: string
  effect: Operation['effect']
  input: I
  output: O
  // Default deny. A function operation must resolve a function/<name> target.
  delegation?: 'operation' | 'function'
  // Take the write lock up front for local changes to workspace authority.
  exclusive?: true
  // Only for human decisions. The summary is recomputed at submission.
  decision?(call: Call, input: Static<I>, plan: Plan): unknown
  authorize(call: Call, input: Static<I>): Plan | Promise<Plan>
  execute(call: Call, input: Static<I>, plan: Plan): Static<O> | Promise<Static<O>>
}): Operation {
  const { name, effect, input, output } = spec
  return {
    name,
    ...(spec.description && { description: spec.description }),
    effect,
    input,
    output,
    human: spec.decision !== undefined,
    ...(spec.delegation && { delegation: spec.delegation }),
    ...(spec.exclusive && { exclusive: spec.exclusive }),
    async prepare(call, value) {
      if (!matches(input, value)) throw new Refusal('invalid_input')
      const plan = await spec.authorize(call, value)
      return {
        target: plan.target,
        ...(plan.run && { run: plan.run }),
        // Reauthorize a repeat, but do not prepare a new decision over
        // a row that may already have changed because of that very request.
        ...(spec.decision && { summary: () => spec.decision?.(call, value, plan) }),
        async execute() {
          return checked(output, await spec.execute(call, value, plan))
        },
      }
    },
  }
}

// Network reads cannot borrow a transaction or hold the workspace lock.
// Only a read can be split this way. Mutations use receipts and action records.
export function outsideRead<I extends TSchema, O extends TSchema, Plan extends Authorized>(spec: {
  name: string
  description?: string
  input: I
  output: O
  // Default deny, as for any operation.
  delegation?: 'operation' | 'function'
  // Runs before the read and again before the answer is disclosed.
  authorize(call: Call, input: Static<I>): Plan | Promise<Plan>
  // Must limit its own time. An answer may be thrown away, so it must be safe to repeat.
  read(plan: Plan, input: Static<I>): Promise<Static<O>>
  // Records evidence of the read, atomically with its disclosure. Uses the current
  // call and the plan that was actually read. Failing here withholds the answer.
  disclosed?(call: Call, input: Static<I>, plan: Plan, output: Static<O>): Promise<void>
}): Operation {
  const { name, input, output } = spec
  return {
    name,
    ...(spec.description && { description: spec.description }),
    effect: 'read',
    input,
    output,
    human: false,
    ...(spec.delegation && { delegation: spec.delegation }),
    outsideRead: true,
    async prepare(call, value) {
      if (!matches(input, value)) throw new Refusal('invalid_input')
      const plan = await spec.authorize(call, value)
      return {
        target: plan.target,
        ...(plan.run && { run: plan.run }),
        ...(plan.readStamp !== undefined && { readStamp: plan.readStamp }),
        execute: async () => checked(output, await spec.read(plan, value)),
        async disclosed(current, answer) {
          await spec.disclosed?.(current, value, plan, checked(output, answer))
        },
      }
    },
  }
}

interface Attempt {
  actor: string | null
  represented?: string
  grant?: string | null
  trace: string
  operation: string
  target: string | null
  revision: string | null
  run: string | null
  repeatOf?: string
}
export async function audit(tx: Tx, event: Attempt, outcome: string) {
  await tx.query(
    `insert into audit_event(trace,actor,operation,target,revision,run,outcome,repeat_of,represented,grant_id)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      event.trace,
      event.actor,
      event.operation,
      event.target,
      event.revision,
      event.run,
      outcome,
      event.repeatOf ?? null,
      event.represented ?? null,
      event.grant ?? null,
    ],
  )
}

export type Reply =
  | { ok: true; trace: string; result: unknown }
  | { ok: false; trace: string; code: Refusal['code']; message: string; challenge?: Challenge }

function failure(trace: string, error: unknown): Extract<Reply, { ok: false }> {
  const { code, message } = error instanceof Refusal ? error : new Refusal('unavailable')
  return { ok: false, trace, code, message }
}

interface Lookup {
  read: Prepared
  op: Operation
  session: Session | Delegation
}

// Runs one transaction of an outside read for a saved turn. The savepoint inside
// `work` cannot release these locks, so a stop or correction lands either before
// this check or after the answer is saved.
async function duringTurn<T extends Reply | Lookup>(
  tx: Tx,
  turn: AgentRead | undefined,
  attempt: Attempt,
  work: (tx: Tx) => Promise<T>,
): Promise<T | Reply> {
  if (!turn) return work(tx)
  const workspace = await currentWorkspace(tx)
  try {
    await turn.current(tx, workspace)
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    attempt.revision ??= workspace.revision
    await audit(tx, attempt, error.code)
    return failure(attempt.trace, error)
  }
  const reply = await work(tx)
  if (!('read' in reply)) await turn.deliver(tx, reply)
  return reply
}

// Resolve delegated authority from current state. An outside read does this twice.
async function authorize(
  op: Operation,
  call: Call,
  session: Session | Delegation,
  options: RequestOptions,
) {
  if (!('agent' in session)) return call
  const agent = await delegate(call.tx, call.workspace, session)
  requireAccess(availableToAgent(op, agent) && !options.proof)
  return { ...call, agent }
}

function requireFunction(op: Operation, { agent }: Call, target: string) {
  if (agent && op.delegation === 'function')
    requireAccess(
      target.startsWith('function/') && mayCall(agent, op.name, target.slice('function/'.length)),
    )
}

// The read is released only after the first audit commits. Recheck before
// disclosing the answer. If the configuration changed, ask for a fresh read.
async function completeRead(
  pool: Pool,
  lookup: Lookup,
  attempt: Attempt,
  input: unknown,
  options: RequestOptions,
): Promise<Reply> {
  const { trace } = attempt
  const { op, session, read } = lookup
  const answer = await read.execute().then(
    (result) => ({ result }),
    () => null,
  )
  const disclose = async (tx: Tx): Promise<Reply> => {
    await tx.query('savepoint disclose')
    try {
      const workspace = await currentWorkspace(tx)
      const delegated = 'agent' in session
      if (options.stillSignedIn ? !(await options.stillSignedIn(tx)) : !delegated)
        throw new Refusal('sign_in')
      const person = delegated ? session.person : await currentPerson(tx, session.userId)
      const call = await authorize(op, { tx, workspace, person, trace }, session, options)
      const current = await op.prepare(call, input)
      requireFunction(op, call, current.target)
      const { actor } = attribution(person, call.agent?.agent)
      if (
        current.target !== attempt.target ||
        current.readStamp !== read.readStamp ||
        workspace.revision !== attempt.revision ||
        actor !== attempt.actor
      )
        throw new Refusal('stale')
      if (!answer) throw new Refusal('unavailable')
      await read.disclosed?.(call, answer.result)
    } catch (error) {
      await tx.query('rollback to savepoint disclose')
      const reply = failure(trace, error)
      await audit(tx, attempt, reply.code)
      return reply
    }
    await audit(tx, attempt, 'ok')
    return { ok: true, trace, result: answer.result }
  }
  return transaction(pool, (tx) => duringTurn(tx, options.agentRead, attempt, disclose)).catch(() =>
    failure(trace, undefined),
  )
}

export function availableToAgent(op: Operation, agent: Delegate) {
  return !!op.delegation && !op.human && mayCall(agent, op.name)
}

export function registry(pool: Pool, operations: readonly Operation[]) {
  const byName = new Map(operations.map((op) => [op.name, op]))
  if (byName.size !== operations.length) throw new Error('Duplicate operation')
  if (operations.some((op) => op.exclusive && op.delegation))
    throw new Error('Delegated tools cannot change workspace authority')
  if (operations.some((op) => op.outsideRead && (op.effect !== 'read' || op.human)))
    throw new Error('Only reads can run outside a transaction')

  return async function invoke(
    session: Session | Delegation | null,
    name: string,
    input: unknown,
    options: RequestOptions = {},
  ): Promise<Reply> {
    const op = byName.get(name)
    const trace = randomUUID()
    const attempt: Attempt = {
      trace,
      operation: op?.name ?? 'unknown',
      actor: null,
      target: null,
      revision: null,
      run: null,
    }
    // Never copy a caller-supplied name, payload, exception or identity into diagnostics.
    const report = observe(pool, trace, attempt.operation)
    const perform = async (tx: Tx): Promise<Reply | Lookup> => {
      await tx.query('savepoint work')
      let result: unknown
      try {
        if (!session) throw new Refusal('sign_in')
        // A tool must not attempt to upgrade the workspace lock, even when a
        // model guesses the name of a person-only authority change.
        const workspace = await currentWorkspace(tx, !('agent' in session) && op?.exclusive)
        if (options.stillSignedIn && !(await options.stillSignedIn(tx)))
          throw new Refusal('sign_in')
        attempt.revision = workspace.revision
        const identity = 'agent' in session ? session : undefined
        const person = 'agent' in session ? session.person : await currentPerson(tx, session.userId)
        const actor = attribution(person, identity?.agent, identity?.grant)
        Object.assign(attempt, actor)
        if (!op) throw new Refusal('unknown_operation')
        const call = await authorize(op, { tx, workspace, person, trace }, session, options)
        const { agent } = call
        if (options.limit !== undefined) {
          const effects = ['read', 'write', 'external']
          if (!effects.includes(options.limit)) throw new Refusal('invalid_input')
          if (effects.indexOf(op.effect) > effects.indexOf(options.limit))
            throw new Refusal('effect_limit')
        }
        if (op.outsideRead) {
          // Every caller needs something to recheck once the answer arrives:
          // a session, an outside grant or a saved turn.
          if (!identity && !options.stillSignedIn) throw new Refusal('sign_in')
          requireAccess(!options.agentStep && (identity?.grant === null) === !!options.agentRead)
        } else requireAccess(!options.agentRead)
        // Reauthorize even a successful repeat. Mutation receipts contain acknowledgements,
        // never the underlying business data. Reads always run again with current access.
        const pending = await op.prepare(call, input)
        attempt.target = pending.target
        requireFunction(op, call, pending.target)
        attempt.run = pending.run ?? null
        const caller = agent ? JSON.stringify([actor.actor, person, agent.grant]) : actor.actor
        const entry =
          op.effect !== 'read' && options.key !== undefined
            ? await receipt(tx, caller, op.name, options.key, input)
            : undefined
        if (entry?.prior) {
          attempt.run = entry.prior.run
          attempt.repeatOf = entry.prior.trace
          result = checked(op.output, entry.prior.result)
        } else {
          if (op.human) {
            const summary = pending.summary?.()
            if ('agent' in session || summary === undefined) throw new Refusal('forbidden')
            const binding = [attempt.actor, op.name, options.key ?? null, input]
            const challenge = await presence(tx, session.sessionId, binding, summary, options.proof)
            if (challenge) {
              await audit(tx, attempt, 'presence_required')
              return { ...failure(trace, new Refusal('presence_required')), challenge }
            }
          } else if (options.proof) throw new Refusal('invalid_input')
          if (op.outsideRead) {
            await audit(tx, attempt, 'reading')
            return { read: pending, op, session }
          }
          result = await pending.execute()
          await entry?.save(trace, attempt.run, result)
        }
      } catch (error) {
        await tx.query('rollback to savepoint work')
        const reply = failure(trace, error)
        await audit(tx, attempt, reply.code)
        return reply
      }
      await audit(tx, attempt, attempt.repeatOf ? 'repeated' : 'ok')
      return { ok: true, trace, result }
    }
    if (options.agentRead && session && 'agent' in session)
      Object.assign(attempt, attribution(session.person, session.agent, session.grant))
    const authorized =
      options.agentStep && session && 'agent' in session
        ? await perform(options.agentStep)
        : await transaction(pool, (tx) =>
            duringTurn(tx, options.agentRead, attempt, perform),
          ).catch(() => failure(trace, undefined))
    const reply =
      'read' in authorized
        ? await completeRead(pool, authorized, attempt, input, options)
        : authorized
    report(reply.ok ? (attempt.repeatOf ? 'repeated' : 'ok') : reply.code, attempt.run)
    return reply
  }
}
