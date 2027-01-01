import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { checkDocs } from '../../scripts/docs.ts'

const good = {
  'GLOSSARY.md': '# Terms\n\n**Run**:\nOne use of a function.\n',
  'docs/concepts/README.md': '- [Run](work/run.md): One use.\n',
  'docs/concepts/work/run.md': '---\nconcept: run\nsummary: "One use."\n---\n\n# Run\n\n## Rules\n',
}

function check(changes: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'docs-'))
  try {
    for (const [file, body] of Object.entries({ ...good, ...changes })) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), body)
    }
    return checkDocs(root).join('\n')
  } finally {
    rmSync(root, { recursive: true })
  }
}

test('accepts good docs', () => {
  assert.equal(
    check({ 'docs/a.md': '[ok](concepts/work/run.md#rules) [web](https://x.test/#y)' }),
    '',
  )
})
test('finds a broken link', () => {
  assert.match(check({ 'docs/a.md': '[x](gone.md)' }), /broken link gone\.md/)
})
test('finds a missing heading', () => {
  assert.match(check({ 'docs/a.md': '[x](concepts/work/run.md#gone)' }), /no heading/)
})
test('finds invalid YAML', () => {
  assert.match(check({ 'docs/a.md': '```yaml\na: [1\n```\n' }), /invalid YAML/)
})
test('finds an undefined term', () => {
  assert.match(check({ 'GLOSSARY.md': '**Run**:\nUses a **widget**.\n' }), /"widget" is used/)
})
test('requires both concept and summary in frontmatter', () => {
  for (const metadata of ['', 'concept: run', 'summary: One use.', 'not a mapping']) {
    const source = `---\n${metadata}\n---\n\n# Run\n\n## Rules\n`
    assert.match(check({ 'docs/concepts/work/run.md': source }), /needs a concept and a summary/)
  }
})
test('checks links in prototype docs but ignores examples in fenced code', () => {
  const file = 'prototypes/example/README.md'
  assert.equal(check({ [file]: '```md\n[example](missing.md)\n```\n' }), '')
  assert.match(check({ [file]: '[example](missing.md)' }), /broken link missing\.md/)
})
test('accepts plural references to defined terms', () => {
  assert.equal(
    check({ 'GLOSSARY.md': '**Run**:\nUses **policies**.\n\n**Policy**:\nLimits **runs**.\n' }),
    '',
  )
})
test('finds a concept missing from the glossary', () => {
  assert.match(check({ 'GLOSSARY.md': '# Terms\n' }), /"run" is not in GLOSSARY/)
})
test('finds a summary that differs from the index', () => {
  assert.match(
    check({ 'docs/concepts/README.md': '- [Run](work/run.md): Old.\n' }),
    /does not match/,
  )
})
