import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const docs = resolve(import.meta.dirname, '../../docs')
const directory = join(docs, 'capabilities')
const read = (file: string) => readFileSync(join(directory, file), 'utf8')

test('the capability index accounts for each concept and matches the evidence rows', () => {
  const index = read('README.md')
  const covered = new Set<string>()
  const levels = ['0', '1', '2', '3', '4', '5', '?']
  for (const file of globSync('*.md', { cwd: directory })) {
    if (file === 'README.md' || file === 'acceptance.md') continue
    const page = read(file)
    const section = page.split('## Capabilities\n')[1]?.split('\n## Production bar\n')[0]
    assert.ok(section && page.includes('\n## Verify\n'), `${file}: missing audit section`)
    const rows = section
      .split('\n')
      .filter((line) => line.startsWith('|'))
      .slice(2)
    assert.ok(rows.length, `${file}: no capabilities`)
    const counts = levels.map(() => 0)
    for (const row of rows) {
      const cells = row
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim())
      const [title, level, evidence] = cells
      const at = levels.indexOf(level ?? '')
      assert.ok(cells.length === 4 && cells.every(Boolean) && at >= 0, `${file}: ${row}`)
      assert.ok(title?.includes(']('), `${file}: missing spec link for ${title}`)
      if (at >= 2 && at <= 5)
        assert.ok(evidence?.includes(']('), `${file}: missing evidence link for ${title}`)
      counts[at] = (counts[at] ?? 0) + 1
      for (const match of row.matchAll(/\]\(\.\.\/(concepts\/[^)#]+\.md)(?:#[^)]*)?\)/g))
        if (match[1]) covered.add(match[1])
    }
    assert.ok(
      index.includes(`](${file}) | ${counts.join(' | ')} |`),
      `${file}: expected ${counts.join(' | ')}`,
    )
  }
  for (const concept of globSync('concepts/*/*.md', { cwd: docs }))
    assert.ok(covered.has(concept), `Missing capability for ${concept}`)
})
