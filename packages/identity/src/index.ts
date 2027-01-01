// Sign-in only. The kernel maps these IDs to people and decides what they may do.
import { type BetterAuthOptions, betterAuth } from 'better-auth'
import { isAPIError } from 'better-auth/api'
import { getMigrations } from 'better-auth/db/migration'
import { Kysely, PostgresDialect, sql } from 'kysely'
import type { Pool, PoolClient } from 'pg'

/** Keeps Better Auth's generic table names, such as `user`, away from the platform's own. */
const schemaName = 'identity'

/** A stable user and session. Neither ID can be used to sign in. */
export type Session = { userId: string; sessionId: string }

// The adapter owns these two transaction-level operations too. Better Auth's
// public revocation API opens a separate transaction: that could revoke a
// session without committing the suspension, or leave one live afterwards.
export async function currentSession(tx: PoolClient, session: Session) {
  const found = await tx.query(
    `select 1 from identity.session
    where id=$1 and "userId"=$2 and "expiresAt">clock_timestamp() for share`,
    [session.sessionId, session.userId],
  )
  return found.rowCount === 1
}

export async function endSessions(tx: PoolClient, userId: string) {
  await tx.query('delete from identity.session where "userId"=$1', [userId])
}

/** A restore can resurrect a deleted session, even for a former employee. */
export async function endRestoredSessions(tx: PoolClient) {
  await tx.query('delete from identity.session')
}

export type Identity = {
  /** Creates a user and returns its permanent ID. Throws if the email is taken. Installer only. */
  provision(email: string, password: string): Promise<string>
  /** Returns a secret session handle, or null if the email or password is wrong. */
  login(email: string, password: string): Promise<string | null>
  /** Returns null for a handle that is invalid, expired or revoked. */
  resolve(handle: string): Promise<Session | null>
  /** Rechecks the password of a signed-in user. Never starts another session. */
  verify(handle: string, password: string): Promise<boolean>
  /** Ends this session. Does nothing if it has already ended. */
  logout(handle: string): Promise<void>
  /** Ends every session the user has now. It does not stop a later login. */
  revokeAll(userId: string): Promise<void>
}

/**
 * Creates or updates the sign-in tables, then returns the sign-in methods. Every method throws if
 * the database is unavailable, so a failure is never mistaken for a wrong password or a completed
 * logout. The caller owns the pool, and limits how often passwords can be tried.
 */
export async function identity(pool: Pool, secret: string): Promise<Identity> {
  if (secret.length < 32) throw new Error('The identity secret needs at least 32 characters.')

  const db = new Kysely<unknown>({ dialect: new PostgresDialect({ pool }) })
  const options = {
    database: { db, type: 'postgres', schemaName, transaction: true },
    // Unlike `secret`, this cannot be replaced by the BETTER_AUTH_SECRETS environment variable.
    secrets: [{ version: 1, value: secret }],
    // By default Better Auth prints emails and database errors.
    logger: { disabled: true },
    telemetry: { enabled: false },
    emailAndPassword: { enabled: true, disableSignUp: true },
  } satisfies BetterAuthOptions

  await safely('migration', () => migrate(db, options))

  const auth = betterAuth(options)
  // The only instance that can create users. It stays private to `provision`.
  const installer = betterAuth({
    ...options,
    emailAndPassword: { enabled: true, autoSignIn: false },
  })
  const context = await safely('setup', () => auth.$context)
  const cookie = context.authCookies.sessionToken.name

  const headersFor = (handle: string) => new Headers({ cookie: `${cookie}=${handle}` })

  /** Includes the session token, which must not leave this module. */
  async function current(handle: string) {
    // Anything else could smuggle a second cookie into the header.
    if (!/^[A-Za-z0-9.%]{1,256}$/.test(handle)) return null
    return unlessRefused(() => auth.api.getSession({ headers: headersFor(handle) }))
  }

  return {
    provision: (email, password) =>
      safely('provisioning', async () => {
        const { user } = await installer.api.signUpEmail({ body: { email, password, name: '' } })
        // Better Auth hides a duplicate email by returning a made-up user that was never saved.
        if (!(await context.internalAdapter.findUserById(user.id))) throw new EmailTaken()
        return user.id
      }),

    login: (email, password) =>
      safely('login', async () => {
        const result = await unlessRefused(() =>
          auth.api.signInEmail({ body: { email, password }, returnHeaders: true }),
        )
        if (!result) return null
        // The signed cookie, not the bare token, so reading the database is not enough to sign in.
        const handle = result.headers
          .getSetCookie()
          .find((line) => line.startsWith(`${cookie}=`))
          ?.slice(cookie.length + 1)
          .split(';')[0]
        if (!handle) throw new Error('Better Auth returned no session cookie.')
        return handle
      }),

    resolve: (handle) =>
      safely('session lookup', async () => {
        const found = await current(handle)
        return found && { userId: found.user.id, sessionId: found.session.id }
      }),

    verify: (handle, password) =>
      safely('password check', async () => {
        const found = await current(handle)
        if (!found || password.length > context.password.config.maxPasswordLength) return false
        // Better Auth's own endpoint for this reports a database failure as "not signed in".
        const account = await context.internalAdapter.findCredentialAccount(found.user.id)
        const hash = account?.password
        if (!hash || !(await context.password.verify({ hash, password }))) return false
        // Checking a password is slow on purpose. The session may have been revoked meanwhile.
        return (await current(handle)) !== null
      }),

    logout: (handle) =>
      safely('logout', async () => {
        // Better Auth's own sign-out reports success even when the database delete fails.
        const found = await current(handle)
        if (found) await context.internalAdapter.deleteSession(found.session.token)
      }),

    revokeAll: (userId) =>
      safely('revocation', () => context.internalAdapter.deleteUserSessions(userId)),
  }
}

/** All or nothing, and one server at a time. */
async function migrate(db: Kysely<unknown>, options: BetterAuthOptions) {
  await db.transaction().execute(async (transaction) => {
    await sql`select pg_advisory_xact_lock(hashtext('dipper.identity.migrate'))`.execute(
      transaction,
    )
    const { runMigrations } = await getMigrations({
      ...options,
      database: { db: transaction, type: 'postgres', schemaName },
    })
    await runMigrations()
  })
}

/** Turns "wrong password" and "no session" into null. Failures of the service itself still throw. */
async function unlessRefused<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await work()
  } catch (error) {
    if (isAPIError(error) && error.statusCode < 500) return null
    throw error
  }
}

class EmailTaken extends Error {
  readonly code = 'EMAIL_TAKEN'
}

/**
 * Replaces an error with one that is safe to log. Database errors can quote emails and stored
 * values, so only the error's code is kept, such as ECONNREFUSED or PASSWORD_TOO_SHORT.
 */
async function safely<T>(step: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    const code = codeOf(error)
    throw new Error(`Identity ${step} failed${code ? `: ${code}` : ''}.`)
  }
}

function codeOf(error: unknown): string | undefined {
  const source: unknown = isAPIError(error) ? error.body : error
  if (typeof source !== 'object' || source === null || !('code' in source)) return undefined
  const { code } = source
  return typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : undefined
}
