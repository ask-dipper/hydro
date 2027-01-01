import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkPackages } from '../../scripts/packages.ts'

const config = (options: object) => ({
  extends: '../../tsconfig.base.json',
  compilerOptions: options,
})

function check(name: string, manifest: object, tsconfig: object) {
  const root = mkdtempSync(join(tmpdir(), 'packages-'))
  try {
    mkdirSync(join(root, 'packages', name), { recursive: true })
    writeFileSync(join(root, 'tsconfig.base.json'), '{"compilerOptions":{"strict":true}}')
    writeFileSync(join(root, 'packages', name, 'package.json'), JSON.stringify(manifest))
    writeFileSync(join(root, 'packages', name, 'tsconfig.json'), JSON.stringify(tsconfig))
    return checkPackages(root).join('\n')
  } finally {
    rmSync(root, { recursive: true })
  }
}

const snowflake = { dependencies: { 'snowflake-sdk': '3.5.0' } }

test('lets the data package use Snowflake', () => {
  assert.equal(check('data', snowflake, config({ rootDir: 'src' })), '')
})
test('stops another package using Snowflake', () => {
  assert.match(
    check('app', snowflake, config({ rootDir: 'src' })),
    /only packages\/data may depend/,
  )
})
test('keeps both sides of the MCP protocol in the adapter', () => {
  for (const spec of ['@modelcontextprotocol/client', '@modelcontextprotocol/server']) {
    const manifest = { dependencies: { [spec]: '2.6.0' } }
    assert.equal(check('mcp', manifest, config({ rootDir: 'src' })), '')
    assert.match(
      check('kernel', manifest, config({ rootDir: 'src' })),
      /only packages\/mcp may depend/,
    )
  }
})

for (const field of [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
]) {
  test(`keeps DBOS in the durable package for ${field}`, () => {
    const manifest = { [field]: { '@dbos-inc/dbos-sdk': '5.9.0' } }
    const settings = config({ rootDir: 'src' })
    assert.equal(check('durable', manifest, settings), '')
    assert.match(
      check('app', manifest, settings),
      /only packages\/durable may depend on @dbos-inc\/dbos-sdk/,
    )
  })
}

test('requires rootDir, so relative imports cannot cross packages', () => {
  assert.match(check('app', {}, config({})), /must set rootDir/)
})
test('stops a package loosening the shared settings', () => {
  assert.match(
    check('app', {}, config({ rootDir: 'src', strict: false })),
    /must not override strict/,
  )
})
test('requires the shared settings', () => {
  assert.match(check('app', {}, { compilerOptions: { rootDir: 'src' } }), /must extend/)
})
