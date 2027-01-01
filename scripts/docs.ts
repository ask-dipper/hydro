// Checks the specs: links and anchors, YAML syntax, glossary terms, and the concept index.
import { globSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, normalize, relative, resolve } from 'node:path'
import { parse } from 'yaml'

const slug = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replaceAll(' ', '-')

const matches = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].map((m) => m[1] ?? '')
const exists = (path: string) => statSync(path, { throwIfNoEntry: false }) !== undefined
const withoutCode = (text: string) => text.replace(/^```.*?^```/gms, '')

export function checkDocs(root: string): string[] {
  const problems: string[] = []
  const files = globSync(['*.md', 'docs/**/*.md', 'prototypes/*/*.md'], { cwd: root }).sort()
  const text = new Map(files.map((f) => [f, readFileSync(join(root, f), 'utf8')]))
  const anchors = new Map(
    [...text].map(([f, s]) => [f, new Set(matches(withoutCode(s), /^#+ (.+)$/gm).map(slug))]),
  )

  const readYaml = (file: string, source: string): unknown => {
    try {
      return parse(source)
    } catch (error) {
      problems.push(`${file}: invalid YAML: ${error instanceof Error ? error.message : 'unknown'}`)
      return undefined
    }
  }

  for (const [file, body] of text) {
    for (const block of matches(body, /^```yaml\n(.*?)^```/gms)) readYaml(file, block)
    for (const link of matches(withoutCode(body), /\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/.test(link)) continue
      const [path = '', anchor] = link.split('#')
      const target = path ? normalize(join(dirname(file), path)) : file
      if (!exists(join(root, target))) problems.push(`${file}: broken link ${link}`)
      else if (anchor && anchors.has(target) && !anchors.get(target)?.has(anchor))
        problems.push(`${file}: no heading for ${link}`)
    }
  }

  const glossary = text.get('GLOSSARY.md') ?? ''
  const terms = new Set(matches(glossary, /^\*\*(.+?)\*\*:/gm).map((t) => t.toLowerCase()))
  const defined = (term: string) =>
    [term, term.replace(/s$/, ''), term.replace(/ies$/, 'y')].some((t) => terms.has(t))
  for (const term of new Set(matches(glossary, /\*\*(.+?)\*\*/g)))
    if (!defined(term.toLowerCase()))
      problems.push(`GLOSSARY.md: "${term}" is used but not defined`)

  const index = text.get('docs/concepts/README.md') ?? ''
  for (const [file, body] of text) {
    if (!/^docs\/concepts\/.+\/.+\.md$/.test(file)) continue
    const meta = readYaml(file, /^---\n(.*?)^---$/ms.exec(body)?.[1] ?? '')
    const has = typeof meta === 'object' && meta !== null
    const concept = has && 'concept' in meta ? String(meta.concept) : ''
    const summary = has && 'summary' in meta ? String(meta.summary) : ''
    if (!concept || !summary) {
      problems.push(`${file}: needs a concept and a summary in its frontmatter`)
      continue
    }
    if (!defined(concept.replaceAll(/[-_]/g, ' ').toLowerCase()))
      problems.push(`${file}: "${concept}" is not in GLOSSARY.md`)
    if (!index.includes(`](${relative('docs/concepts', file)}): ${summary}`))
      problems.push(`${file}: summary does not match docs/concepts/README.md`)
  }
  return problems
}

if (import.meta.main) {
  const problems = checkDocs(resolve(import.meta.dirname, '..'))
  for (const problem of problems) console.log(problem)
  process.exitCode = problems.length > 0 ? 1 : 0
}
