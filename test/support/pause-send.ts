// Preloaded only in a child server. Leave its socket and CLI alive so a test
// can cancel and rerun in the gap between the commit and any network I/O.
import { writeSync } from 'node:fs'
const send = globalThis.fetch
globalThis.fetch = async (input, options) => {
  if (typeof input === 'string' && input.includes('/actions/') && options?.method === 'POST') {
    writeSync(2, 'paused-before-io\n')
    await new Promise<never>(() => {})
  }
  return send(input, options)
}
