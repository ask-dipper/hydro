import type { Connection, Driver, Statement } from '../src/driver.ts'

type Bind = string | number | boolean | null
type Row = (string | null)[]
interface Copy {
  id: string
  run: string
  digest: string | null
  generation: number
  observedAt: string
  records: number
  state: string
}
interface Stored {
  copy: string
  id: string
  version: number
  amount: number
  state: string
  revision: string
}
interface State {
  turns: number
  generation: number
  current: string | null
  copies: Copy[]
  rows: Stored[]
  fences: string[]
}
interface Session {
  open: boolean
  /** Uncommitted writes, or undefined outside a transaction. */
  writes: ((state: State) => void)[] | undefined
  log: string[]
}
export interface Faults {
  /** Lets a second writer take the turn without waiting. */
  unlocked?: boolean
  /** Statements that report success and change nothing. */
  ignore?: (sql: string) => boolean
  /** An error code to fail a statement with, instead of running it. */
  fail?: (sql: string) => string | undefined
  /** The statement runs and its answer never comes. */
  hang?: (sql: string) => boolean
  /** Changes what a statement answers. */
  answer?: (sql: string, rows: Row[]) => Row[]
  /** Whether the nth sign-out is confirmed. */
  confirm?: (session: number) => boolean
}

/**
 * A small model of Snowflake's transactions for the record copy SQL: committed reads, a table lock
 * that writers wait for, and a rollback when a session ends. It recognizes statements by how they
 * start and does not run SQL, so only a live run can prove what the SQL itself means.
 */
export function recordWarehouse(identity: Row, faults: Faults = {}) {
  const sessions: Session[] = []
  const schemas = new Map<string, string>()
  const everCreated: string[] = []
  const state: State = {
    turns: 0,
    generation: 0,
    current: null,
    copies: [],
    rows: [],
    fences: [],
  }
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
  const lock = async (session: Session) => {
    while (!faults.unlocked && holder !== undefined && holder !== session) await released.promise
    if (session.writes !== undefined && session.open) holder ??= session
  }
  const view = (session: Session) => {
    const seen = structuredClone(state)
    for (const write of session.writes ?? []) write(seen)
    return seen
  }

  async function execute(session: Session, sql: string, binds: Bind[]): Promise<Row[]> {
    const text = (index: number) => String(binds[index])
    if (sql.startsWith('USE ')) return [['done']]
    if (sql.includes('CURRENT_ACCOUNT()')) return [identity]

    const created = /^CREATE TRANSIENT SCHEMA DIPPER_DEV\.(\w+) COMMENT = '(\w+)'$/.exec(sql)
    if (created?.[1] && created[2]) {
      schemas.set(created[1], created[2])
      everCreated.push(created[1])
      return [['created']]
    }
    if (/^CREATE TRANSIENT TABLE DIPPER_DEV\.\w+\.\w+ /.test(sql)) return [['created']]
    if (sql.startsWith('SELECT s.schema_owner')) {
      const comment = schemas.get(/s\.schema_name = '(\w+)'/.exec(sql)?.[1] ?? '')
      return comment ? [['DIPPER_DEV_ROLE', comment, 'YES', '0']] : []
    }
    const dropped = /^DROP SCHEMA DIPPER_DEV\.(\w+) RESTRICT$/.exec(sql)
    if (dropped) {
      schemas.delete(dropped[1] ?? '')
      return [['dropped']]
    }
    if (sql.startsWith('SELECT COUNT(*) FROM DIPPER_DEV.INFORMATION_SCHEMA.SCHEMATA'))
      return [[schemas.has(/schema_name = '(\w+)'/.exec(sql)?.[1] ?? '') ? '1' : '0']]

    if (sql === 'BEGIN TRANSACTION') {
      session.writes = []
      return [['started']]
    }
    if (sql === 'COMMIT' || sql === 'ROLLBACK') {
      finish(session, sql === 'COMMIT')
      return [['done']]
    }

    const write = (rows: number, change: (to: State) => void): Row[] => {
      if (session.writes === undefined) throw new Error('A write outside a transaction')
      if (!faults.ignore?.(sql)) session.writes.push(change)
      return [[String(rows)]]
    }
    if (/^UPDATE \S+\.COPY_CONTROL SET turns = turns \+ 1$/.test(sql)) {
      await lock(session)
      return write(1, (to) => void to.turns++)
    }
    const seen = view(session)
    const holding = (to: State) =>
      new Set(to.rows.filter((row) => row.id === binds[0]).map((row) => row.copy))
    if (/^INSERT INTO \S+\.RECORD_COPY\n/.test(sql)) {
      const [id, run, digest, observedAt] = [text(0), text(1), text(2), text(4)]
      const [generation, records] = [Number(binds[3]), Number(binds[5])]
      const copy = { id, run, digest, generation, observedAt, records, state: 'staged' }
      return write(1, (to) => void to.copies.push(copy))
    }
    if (/^INSERT INTO \S+\.RECORD_ROW\n/.test(sql)) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The proof wrote this JSON.
      const given = JSON.parse(text(1)) as Omit<Stored, 'copy'>[]
      return write(given.length, (to) =>
        to.rows.push(...given.map((row) => ({ ...row, copy: text(0) }))),
      )
    }
    if (/^INSERT INTO \S+\.RECORD_ERASURE /.test(sql))
      return write(1, (to) => void to.fences.push(text(0)))
    if (sql.includes(`SET copy_state = 'published'`)) {
      const isMine = (copy: Copy) => copy.id === binds[0] && copy.state === 'staged'
      return write(seen.copies.filter(isMine).length, (to) => {
        for (const copy of to.copies.filter(isMine)) copy.state = 'published'
      })
    }
    if (sql.includes('SET current_copy = ?')) {
      const isOlder = (to: State) => to.generation < Number(binds[2])
      return write(isOlder(seen) ? 1 : 0, (to) => {
        if (isOlder(to)) Object.assign(to, { current: text(0), generation: Number(binds[1]) })
      })
    }
    if (sql.includes('SET current_copy = NULL'))
      return write(holding(seen).has(seen.current ?? '') ? 1 : 0, (to) => {
        if (holding(to).has(to.current ?? '')) to.current = null
      })
    if (sql.includes(`SET copy_state = 'erased'`))
      return write(holding(seen).size, (to) => {
        const held = holding(to)
        for (const copy of to.copies)
          if (held.has(copy.id)) Object.assign(copy, { state: 'erased', digest: null })
      })
    if (/^DELETE FROM \S+\.RECORD_ROW WHERE record_id = \?$/.test(sql))
      return write(seen.rows.filter((row) => row.id === binds[0]).length, (to) => {
        to.rows = to.rows.filter((row) => row.id !== binds[0])
      })

    if (sql.startsWith('SELECT copy_id, content_digest'))
      return seen.copies
        .filter((copy) => copy.run === binds[0])
        .map((copy) => [copy.id, copy.digest, copy.state])
    if (/^SELECT COUNT\(\*\) FROM \S+\.RECORD_ERASURE /.test(sql))
      return [[String(seen.fences.filter((id) => id === binds[0]).length)]]
    if (sql.startsWith('SELECT record_id')) return seen.fences.toSorted().map((id) => [id])
    if (sql.startsWith('SELECT (SELECT COUNT(*)'))
      return [
        [
          String(seen.rows.filter((row) => row.id === binds[0]).length),
          String(seen.fences.filter((id) => id === binds[1]).length),
          String(seen.copies.filter((copy) => copy.state === 'erased' && copy.digest).length),
        ],
      ]
    if (sql.startsWith('WITH mine')) {
      const copy = seen.copies.find((each) => each.id === binds[1])
      if (!copy) return []
      const mine = seen.rows.filter((row) => row.copy === binds[0])
      const shown = new Set(
        seen.copies.filter((each) => each.state !== 'staged').map((each) => each.id),
      )
      const behind = mine.flatMap((row) =>
        seen.rows.filter(
          (each) =>
            each.id === row.id &&
            shown.has(each.copy) &&
            (each.version > row.version ||
              (each.version === row.version &&
                (each.amount !== row.amount ||
                  each.state !== row.state ||
                  each.revision !== row.revision))),
        ),
      )
      return [
        [
          copy.state,
          ...[
            copy.generation,
            seen.generation,
            copy.records,
            mine.length,
            new Set(mine.map((row) => row.id)).size,
            mine.filter((row) => seen.fences.includes(row.id)).length,
            behind.length,
          ].map(String),
        ],
      ]
    }
    const current = seen.copies.find((copy) => copy.id === seen.current)
    const rows = seen.rows.filter((row) => row.copy === current?.id)
    if (sql.startsWith('SELECT r.record_id'))
      return rows
        .toSorted((a, b) => (a.id < b.id ? -1 : 1))
        .map((row) => [
          row.id,
          String(row.version),
          String(row.amount),
          row.state,
          row.revision,
          row.copy,
          String(current?.generation),
          current?.observedAt ?? null,
        ])
    if (sql.startsWith('SELECT m.copy_id')) {
      if (!current) return []
      const ready = rows.filter((row) => row.state === 'ready')
      const sum = ready.length ? String(ready.reduce((all, row) => all + row.amount, 0)) : null
      const { id, generation, observedAt } = current
      return [[id, String(generation), observedAt, String(ready.length), sum]]
    }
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
        callback(faults.confirm?.(number) === false ? new Error('secret') : undefined)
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
          const code = faults.fail?.(sqlText)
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
  return {
    load: () => Promise.resolve(driver),
    sessions,
    schemas,
    everCreated,
    state,
    sent: () => sessions.flatMap(({ log }) => log),
  }
}
