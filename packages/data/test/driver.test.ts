import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

// Exercises the real SDK up to its first connection, which Node's permissions deny.
test('the driver loads on first use, stays silent and ignores settings on the machine', () => {
  const home = mkdtempSync(join(tmpdir(), 'dipper-data-'))
  try {
    // The SDK would otherwise find this and log to the folder.
    const logging = JSON.stringify({ common: { log_level: 'TRACE', log_path: home } })
    writeFileSync(join(home, 'sf_client_config.json'), logging, { mode: 0o600 })
    const child = spawnSync(
      process.execPath,
      [
        '--permission',
        '--allow-addons', // So that a native binary would load, and be seen.
        '--disable-warning=PERM0001',
        '--allow-fs-read=*',
        `--allow-fs-write=${home}`,
        join(import.meta.dirname, 'load.ts'),
      ],
      {
        cwd: home,
        encoding: 'utf8',
        env: { HOME: home, HTTPS_PROXY: 'http://127.0.0.1:9', AWS_EC2_METADATA_DISABLED: 'true' },
      },
    )
    assert.equal(child.stderr, '')
    assert.deepEqual(JSON.parse(child.stdout), {
      before: false,
      after: true,
      result: 'unavailable',
      native: false,
      dialed: ['dipper-test.snowflakecomputing.com'],
      redirects: [0, 0, 0, 0], // One request and three retries, none allowed to redirect.
    })
    assert.deepEqual(readdirSync(home), ['sf_client_config.json'])
  } finally {
    rmSync(home, { recursive: true })
  }
})
