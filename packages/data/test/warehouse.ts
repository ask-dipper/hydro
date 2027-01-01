import type { Connection, Driver, Statement } from '../src/driver.ts'

type Bind = string | number | boolean | null
type Row = (string | null)[]
interface Version {
  id: string
  sequence: number
  run: string
  digest: string
  observedAt: string
}
interface Day {
  publication: string
  day: string
  orders: number
}
interface StoredOrder {
  publication: string
  id: string
  day: string
  subtotal: string
}
interface State {
  turns: number
  current: string | null
  versions: Version[]
  days: Day[]
  orders: StoredOrder[]
}
interface Session {
  open: boolean
  /** Uncommitted writes, or undefined outside a transaction. */
  writes: ((state: State) => void)[] | undefined
  log: string[]
}
export interface Schema {
  owner: string
  comment: string
  /** Objects this proof does not know. */
  strangers: number
}
export interface Faults {
  /** Lets a second publisher write without waiting. With `read`, its next check waits instead. */
  unlocked?: 'always' | 'read'
  /** An error code to fail a statement with, instead of running it. */
  fail?: (sql: string, schemas: Map<string, Schema>) => string | undefined
  /** The statement runs and its answer never comes. */
  hang?: (sql: string) => boolean
  /** Changes what a statement answers. */
  answer?: (sql: string, rows: Row[]) => Row[]
  /** Whether the nth sign-out is confirmed. */
  confirm?: (session: number) => boolean
}

/** Stored as whole ten-billionths, so sums are exact. */
const units = (amount: string) => {
  const [whole = '', fraction = ''] = amount.split('.')
  return BigInt(whole + fraction.padEnd(10, '0'))
}
const decimal = (sum: bigint) => {
  const digits = sum.toString().padStart(11, '0')
  return `${digits.slice(0, -10)}.${digits.slice(-10)}`
}
const parse = <T>(json: Bind | undefined) => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The platform wrote this JSON.
  return JSON.parse(String(json)) as T[]
}

/**
 * A small model of Snowflake's transactions for the publication SQL: committed reads, a table lock
 * that writers wait for, and a rollback when a session ends. It recognizes statements by how they
 * start and does not run SQL, so only a live run can prove what the SQL itself means.
 */
export function warehouse(identity: Row, faults: Faults = {}) {
  const sessions: Session[] = []
  const schemas = new Map<string, Schema>()
  const everCreated: string[] = []
  const state: State = { turns: 0, current: null, versions: [], days: [], orders: [] }
  let holder: Session | undefined
  let released = Promise.withResolvers<void>()

  const finish = (session: Session, commit: boolean) => {
    if (commit) for (const write of session.writes ?? []) write(state)
    session.writes = undefined
    if (holder !== session) return
    holder = undefined
    released.resolve()
    released = Promise.withResolvers()
  }
  const free = async (session: Session) => {
    while (holder !== undefined && holder !== session) await released.promise
  }
  const lock = async (session: Session) => {
    if (faults.unlocked !== undefined && holder !== undefined) return
    await free(session)
    if (session.writes !== undefined) holder = session
  }
  const view = (session: Session) => {
    const seen = structuredClone(state)
    for (const write of session.writes ?? []) write(seen)
    return seen
  }
  const write = (session: Session, change: (state: State) => void, rows: number): Row[] => {
    if (session.writes === undefined) change(state)
    else session.writes.push(change)
    return [[String(rows)]]
  }

  async function execute(session: Session, sql: string, binds: Bind[]): Promise<Row[]> {
    const text = (index: number) => String(binds[index])
    const outside = (day: string, from: number) => day < text(from) || day >= text(from + 1)
    if (sql.startsWith('USE ')) return [['done']]
    if (sql.includes('CURRENT_ACCOUNT()')) return [identity]

    const schema = /^CREATE TRANSIENT SCHEMA DIPPER_DEV\.(\w+) COMMENT = '(\w+)'$/.exec(sql)
    if (schema) {
      const [, name = '', comment = ''] = schema
      schemas.set(name, { owner: 'DIPPER_DEV_ROLE', comment, strangers: 0 })
      everCreated.push(name)
      return [['created']]
    }
    const table = /^CREATE TRANSIENT TABLE DIPPER_DEV\.\w+\.\w+ /.test(sql)
    if (table) {
      finish(session, true) // DDL commits whatever is open.
      return [['created']]
    }
    const drop = /^DROP SCHEMA DIPPER_DEV\.(\w+) RESTRICT$/.exec(sql)
    if (drop) {
      schemas.delete(drop[1] ?? '')
      return [['dropped']]
    }
    if (sql.startsWith('SELECT s.schema_owner')) {
      const found = schemas.get(/s\.schema_name = '(\w+)'/.exec(sql)?.[1] ?? '')
      return found ? [[found.owner, found.comment, 'YES', String(found.strangers)]] : []
    }
    if (sql.startsWith('SELECT COUNT(*) FROM DIPPER_DEV.INFORMATION_SCHEMA.SCHEMATA'))
      return [[schemas.has(/schema_name = '(\w+)'/.exec(sql)?.[1] ?? '') ? '1' : '0']]

    if (sql === 'BEGIN TRANSACTION') {
      session.writes ??= []
      return [['started']]
    }
    if (sql === 'COMMIT' || sql === 'ROLLBACK') {
      finish(session, sql === 'COMMIT')
      return [['done']]
    }
    if (/^UPDATE \S+\.PUBLICATION_CONTROL SET turns = turns \+ 1$/.test(sql)) {
      await lock(session)
      return write(session, (to) => void (to.turns += 1), 1)
    }
    if (/^UPDATE \S+\.PUBLICATION_CONTROL SET current_publication = \?/.test(sql)) {
      await lock(session)
      const matches = view(session).current === binds[1]
      const move = (to: State) => void (to.current = text(0))
      return matches ? write(session, move, 1) : [['0']]
    }
    if (/^INSERT INTO \S+\.PUBLICATION\n/.test(sql)) {
      const [id, sequence, , run, digest] = binds.map(String)
      if (id === undefined || run === undefined || digest === undefined) throw new Error(sql)
      const version = { id, sequence: Number(sequence), run, digest, observedAt: text(7) }
      return write(session, (to) => void to.versions.push(version), 1)
    }
    if (/^INSERT INTO \S+\.PUBLICATION_(DAY|ORDER) /.test(sql)) {
      const publication = text(0)
      const carried = <T extends { publication: string; day: string }>(rows: T[]) =>
        rows.filter((row) => row.publication === binds[1] && outside(row.day, 2))
      const own = <T>(rows: T[]) => rows.map((row) => ({ ...row, publication }))
      if (sql.includes('.PUBLICATION_DAY ')) {
        const days = own([...carried(view(session).days), ...parse<Day>(binds[6])])
        return write(session, (to) => void to.days.push(...days), days.length)
      }
      const orders = own([...carried(view(session).orders), ...parse<StoredOrder>(binds[5])])
      return write(session, (to) => void to.orders.push(...orders), orders.length)
    }

    if (faults.unlocked === 'read' && sql.startsWith('WITH base AS')) await free(session)
    const seen = view(session)
    const version = seen.versions.find((each) => each.id === seen.current)
    const mine = seen.orders.filter((order) => order.publication === seen.current)
    if (sql.startsWith('WITH base AS')) {
      const loaded = new Set(parse<StoredOrder>(binds[4]).map((order) => order.id))
      const days = seen.days.filter((day) => day.publication === seen.current)
      const kept = mine.filter((order) => outside(order.day, 0))
      const replaced = mine.filter((order) => !outside(order.day, 0))
      const earlier = seen.versions.find((each) => each.run === binds[5])
      return [
        [
          seen.current,
          version?.observedAt ?? null,
          String(version?.sequence ?? 0),
          String(Math.max(0, ...seen.versions.map((each) => each.sequence))),
          earlier?.id ?? null,
          earlier?.digest ?? null,
          String(days.filter((day) => outside(day.day, 0)).length),
          String(kept.length),
          String(kept.filter((order) => loaded.has(order.id)).length),
          String(replaced.filter((order) => !loaded.has(order.id)).length),
        ],
      ]
    }
    if (/^SELECT id FROM \S+\.PUBLICATION WHERE run = \?$/.test(sql))
      return seen.versions.filter((each) => each.run === binds[0]).map((each) => [each.id])
    if (sql.startsWith('SELECT p.id'))
      return [
        [
          seen.current,
          String(version?.sequence ?? 0),
          String(seen.turns),
          version?.observedAt ?? null,
          String(mine.length),
          mine.length === 0
            ? null
            : decimal(mine.reduce((sum, order) => sum + units(order.subtotal), 0n)),
        ],
      ]
    throw new Error(`The model does not know this statement: ${sql}`)
  }

  const connect = (): Connection => {
    const session: Session = { open: true, writes: undefined, log: [] }
    sessions.push(session)
    const number = sessions.length
    return {
      connect: (callback) => callback(undefined),
      destroy: (callback) => {
        session.open = false
        finish(session, false)
        if (faults.confirm?.(number) !== false) callback(undefined)
      },
      execute: ({ sqlText, binds, complete }) => {
        session.log.push(sqlText)
        const answer: { rows: Row[] } = { rows: [] }
        const statement: Statement = {
          getColumns: () =>
            (answer.rows[0] ?? []).map(() => ({ getName: () => 'C', getType: () => 'text' })),
          getNumRows: () => answer.rows.length,
          streamRows: () => {
            const stream = async function* () {
              yield* answer.rows
            }
            return Object.assign(stream(), { destroy: () => undefined })
          },
          cancel: (callback) => callback(undefined),
        }
        setImmediate(() => {
          const code = faults.fail?.(sqlText, schemas)
          if (code !== undefined)
            return complete(Object.assign(new Error('secret'), { code }), statement)
          execute(session, sqlText, binds).then(
            (rows) => {
              answer.rows = faults.answer?.(sqlText, rows) ?? rows
              if (!faults.hang?.(sqlText)) complete(undefined, statement)
            },
            (error: unknown) => complete(error, statement),
          )
        })
        return statement
      },
    }
  }
  const driver: Driver = { createConnection: connect }
  return { load: () => Promise.resolve(driver), sessions, schemas, everCreated, state }
}
