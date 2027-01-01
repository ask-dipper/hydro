import { lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { text } from 'node:stream/consumers'

/** Ask for one line. Ctrl+C or a closed terminal rejects. */
export async function ask(query: string, output: Writable) {
  const prompt = createInterface({ input: process.stdin, terminal: true, historySize: 0, output })
  const cancel = new AbortController()
  prompt.once('SIGINT', () => cancel.abort())
  prompt.once('close', () => cancel.abort())
  try {
    return await prompt.question(query, { signal: cancel.signal })
  } finally {
    prompt.close()
    process.stderr.write('\n')
  }
}

export async function password(fromPipe: boolean) {
  if (fromPipe) {
    if (process.stdin.isTTY) throw new Error('Use the terminal prompt')
    return (await text(process.stdin)).replace(/\r?\n$/, '')
  }
  if (!process.stdin.isTTY) throw new Error('A terminal is required')
  process.stderr.write('Password: ')
  // readline handles editing in raw mode. Discard every character it would echo.
  const hidden = new Writable({
    write(_chunk, _encoding, done) {
      done()
    },
  })
  return ask('', hidden)
}

async function privatePath(path: string) {
  const info = await lstat(path)
  if (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) throw new Error('Not private')
  return info
}

export async function profile(port: string) {
  const directory = process.env['DIPPER_HOME'] ?? join(homedir(), '.dipper')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  if (!(await privatePath(directory)).isDirectory()) throw new Error('Not a directory')
  const file = join(directory, 'local-' + port + '.session')
  return {
    async read() {
      if (!(await privatePath(file)).isFile()) throw new Error('Not a file')
      return readFile(file, 'utf8')
    },
    // Never replace a live session by accident.
    save: (handle: string) => writeFile(file, handle, { mode: 0o600, flag: 'wx' }),
    remove: () => unlink(file),
  }
}
