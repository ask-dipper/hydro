#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { text } from 'node:stream/consumers'
import { chat, chatUsage, line, type Call } from './chat.ts'
import { password, profile } from './credentials.ts'
import { wait, waitUsage } from './wait.ts'

const usage = `dipper login EMAIL [--password-stdin]
dipper whoami | logout | status
dipper trace run/<id>
${chatUsage}
${waitUsage}
dipper DOMAIN ACTION [--input JSON|-] [--key KEY] [--effect-limit read|write|external] [--password-stdin]
Set DIPPER_URL to the printed loopback address. Use separate private DIPPER_HOME directories for different people.`

function fail(code: string, message: string) {
  console.error(JSON.stringify({ ok: false, code, message }))
  process.exitCode = 1
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      input: { type: 'string' },
      'effect-limit': { type: 'string' },
      key: { type: 'string' },
      'password-stdin': { type: 'boolean' },
      agent: { type: 'string' },
      conversation: { type: 'string' },
      message: { type: 'string' },
      follow: { type: 'boolean' },
      'private-warehouse': { type: 'string' },
      timeout: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const [first, second, ...extra] = positionals
  if (values.help || !first) {
    console.log(usage)
    return
  }
  const origin = process.env['DIPPER_URL'] ?? 'http://127.0.0.1:4780'
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin))
    return fail('configuration', 'Use the loopback URL printed by the server.')
  const session = await profile(new URL(origin).port)
  const request = async (
    path: string,
    body: unknown,
    handle?: string,
    options: { key?: string | undefined; limit?: string | undefined; signal?: AbortSignal } = {
      key: values.key,
      limit: values['effect-limit'],
    },
  ) => {
    const timeout = AbortSignal.timeout(15000)
    const { post } = await import('./transport.ts')
    const { ok, reply } = await post(
      origin + '/v1/' + path,
      {
        'content-type': 'application/json',
        ...(options.limit !== undefined && { 'Dipper-Effect-Limit': options.limit }),
        ...(options.key !== undefined && { 'Idempotency-Key': options.key }),
        ...(handle ? { authorization: 'Bearer ' + handle } : {}),
      },
      JSON.stringify(body),
      options.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
    )
    if (typeof reply !== 'object' || reply === null) throw new Error('Unexpected response')
    return { ok, reply }
  }
  if (extra.length) return fail('usage', usage)
  const { agent, conversation, message, follow } = values
  const warehouse = values['private-warehouse']
  const forChat = [agent, conversation, message, follow, warehouse].some(
    (flag) => flag !== undefined,
  )
  if (first === 'chat' ? second || values.input !== undefined || values['password-stdin'] : forChat)
    return fail('usage', usage)
  const waits = first === 'run' && second === 'wait'
  if (waits ? values.key !== undefined || values['password-stdin'] : values.timeout !== undefined)
    return fail('usage', waits ? waitUsage : usage)
  if (first === 'login') {
    if (!second || values.input !== undefined) return fail('usage', usage)
    const { ok, reply } = await request('login', {
      email: second,
      password: await password(values['password-stdin'] ?? false),
    })
    if (!ok || !('handle' in reply) || typeof reply.handle !== 'string' || !('person' in reply))
      return fail('sign_in', 'Could not sign in. Check the credentials or try again later.')
    try {
      await session.save(reply.handle)
    } catch {
      await request('logout', {}, reply.handle)
      return fail(
        'profile',
        'Could not save a private session. Log out or choose another DIPPER_HOME.',
      )
    }
    console.log(JSON.stringify({ ok: true, person: reply.person }))
    return
  }
  if (values['password-stdin'] && values.input === '-') return fail('usage', usage)
  const handle = await session.read().catch(() => null)
  if (!handle) return fail('sign_in', 'Sign in using dipper login EMAIL in a private DIPPER_HOME.')
  const call: Call = (operation, input, options) =>
    request('operations/' + operation, input, handle, options)
  if (first === 'chat')
    return chat(call, {
      agent,
      conversation,
      message,
      follow,
      warehouse,
      key: values.key,
      limit: values['effect-limit'],
    })
  if (first === 'logout') {
    if (second || values.input !== undefined) return fail('usage', usage)
    const { ok } = await request('logout', {}, handle)
    if (!ok) return fail('logout', 'Could not end your session. Retry logout.')
    await session.remove()
    console.log(JSON.stringify({ ok: true }))
    return
  }
  const trace = first === 'trace' && second?.startsWith('run/')
  if (trace && values.input !== undefined) return fail('usage', usage)
  const operation = trace ? 'trace' : positionals.join('.')
  if (!/^[a-z_]+(\.[a-z_]+)?$/.test(operation)) return fail('usage', usage)
  const raw = trace
    ? JSON.stringify({ run: second?.slice(4) })
    : values.input === '-'
      ? await text(process.stdin)
      : (values.input ?? '{}')
  let input: unknown
  try {
    input = JSON.parse(raw)
  } catch {
    return fail('invalid_input', 'Use JSON for --input.')
  }
  if (waits) return wait(call, input, { timeout: values.timeout, limit: values['effect-limit'] })
  let response = await request('operations/' + operation, input, handle)
  const initial = response.reply
  if (!response.ok && 'challenge' in initial) {
    const challenge = initial.challenge
    if (
      !challenge ||
      typeof challenge !== 'object' ||
      !('nonce' in challenge) ||
      typeof challenge.nonce !== 'string' ||
      !('summary' in challenge)
    )
      throw new Error('Invalid decision challenge')
    // The server, not the calling agent or an app, supplies these consequences.
    console.error(line({ operation, summary: challenge.summary }))
    response = await request(
      'decisions/' + operation,
      {
        input,
        nonce: challenge.nonce,
        password: await password(values['password-stdin'] ?? false),
      },
      handle,
    )
  }
  if (response.ok) console.log(line(response.reply))
  else {
    console.error(line(response.reply))
    process.exitCode = 1
  }
}

if (import.meta.main)
  await main().catch(() =>
    fail(
      'client',
      'Check arguments, private session directory and server availability. Use --help for usage.',
    ),
  )
