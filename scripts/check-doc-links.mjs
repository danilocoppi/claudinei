// Checks relative links and #anchors in the user-facing Markdown docs.
//
//   node scripts/check-doc-links.mjs [files...]
//
// Without arguments it checks README.md and docs/**/*.md, minus the internal
// records listed in INTERNAL. A relative link must point at an existing file or
// folder; an anchor must match a heading slug of the target Markdown file, built
// the way GitHub builds it. External links (http, https, mailto, any scheme) are
// not checked. Links inside fenced code blocks and inline code are ignored.
// Prints every failure as `file:line → target` and exits with 1 if any failed.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))

// Internal records: not user documentation, so they are not scanned. Links that
// point at them from scanned files are still checked.
const INTERNAL = [
  'docs/superpowers/',
  'docs/DECISOES-AUTONOMAS.md',
  'docs/REVISAO.md',
  'docs/frontend-performance.md',
  'docs/background-tasks.md',
]

const toPosix = p => p.split(sep).join('/')
const shown = file => { const rel = relative(process.cwd(), file); return toPosix(rel.startsWith('..') ? file : rel) }
const isInternal = rel => INTERNAL.some(entry => (entry.endsWith('/') ? rel.startsWith(entry) : rel === entry))

function defaultFiles() {
  const files = [join(repo, 'README.md')]
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      const rel = toPosix(relative(repo, full)) + (entry.isDirectory() ? '/' : '')
      if (isInternal(rel)) continue
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.md')) files.push(full)
    }
  }
  walk(join(repo, 'docs'))
  return files.sort()
}

// --- GitHub slugs (github-slugger) ------------------------------------------

// github-slugger drops every character that is not a letter, mark, number,
// connector punctuation (`_`), space or hyphen, then turns each space into `-`.
const NOT_SLUG = /[^\p{L}\p{M}\p{N}\p{Pc} -]/gu
const slugify = text => text.toLowerCase().replace(NOT_SLUG, '').replace(/ /g, '-')

// GitHub slugs the rendered text of the heading, so inline Markdown goes first.
function headingText(raw) {
  return raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '') // images render no text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // [text](url) → text
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1') // [text][ref] → text
    .replace(/<[^>]+>/g, '') // HTML tags
    .replace(/(`+)([\s\S]*?)\1/g, '$2') // inline code keeps its content
    .replace(/(^|[^\p{L}\p{N}])_+([^_]+?)_+(?=[^\p{L}\p{N}]|$)/gu, '$1$2') // _emphasis_
    .replace(/\\(.)/g, '$1') // backslash escapes
    .trim()
}

class Slugger {
  constructor() { this.seen = new Map() }
  slug(text) {
    const base = slugify(text)
    let result = base
    while (this.seen.has(result)) {
      const n = this.seen.get(base) + 1
      this.seen.set(base, n)
      result = `${base}-${n}`
    }
    this.seen.set(result, 0)
    return result
  }
}

// --- Markdown scanning --------------------------------------------------------

// Yields [lineNumber, line] for every line outside fenced code blocks.
function* proseLines(source) {
  const lines = source.split(/\r?\n/)
  let fence = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && /^\s*[`~]+\s*$/.test(line)) fence = null
      continue
    }
    if (marker && !(marker[1][0] === '`' && line.slice(line.indexOf(marker[1]) + marker[1].length).includes('`'))) {
      fence = marker[1]
      continue
    }
    yield [i + 1, line, lines[i + 1]]
  }
}

const anchorCache = new Map()

function anchorsOf(file) {
  if (anchorCache.has(file)) return anchorCache.get(file)
  const anchors = new Set()
  const slugger = new Slugger()
  for (const [, line, next] of proseLines(readFileSync(file, 'utf8'))) {
    const atx = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/.exec(line)
    if (atx) anchors.add(slugger.slug(headingText(atx[2] ?? '')))
    else if (next !== undefined && line.trim() && /^ {0,3}(=+|-+)[ \t]*$/.test(next) && !/^\s*([-*+]|\d+[.)])\s/.test(line) && !line.includes('|'))
      anchors.add(slugger.slug(headingText(line))) // setext heading
    for (const m of line.matchAll(/<[a-z][^>]*?\s(?:id|name)\s*=\s*["']([^"']+)["']/gi)) anchors.add(m[1])
  }
  anchorCache.set(file, anchors)
  return anchors
}

// Returns the targets of the links on one prose line.
function linkTargets(line) {
  const text = line.replace(/(`+)[\s\S]*?\1/g, m => ' '.repeat(m.length)) // inline code is not a link
  const targets = []
  // [text](target) and ![alt](target), with balanced parentheses in the target.
  for (let i = text.indexOf(']('); i !== -1; i = text.indexOf('](', i + 2)) {
    let j = i + 2
    while (text[j] === ' ') j++
    let target = ''
    if (text[j] === '<') {
      const end = text.indexOf('>', j)
      if (end === -1) continue
      target = text.slice(j + 1, end)
    } else {
      let depth = 0
      for (; j < text.length; j++) {
        const c = text[j]
        if (c === '\\') { target += text[++j] ?? ''; continue }
        if (c === '(') depth++
        else if (c === ')') { if (depth === 0) break; depth-- }
        else if (/\s/.test(c) && depth === 0) break
        target += c
      }
    }
    if (target) targets.push(target)
  }
  // [ref]: target
  const def = /^ {0,3}\[[^\]]+\]:\s*<?([^\s>]+)>?/.exec(text)
  if (def) targets.push(def[1])
  // href="…" and src="…" in inline HTML.
  for (const m of text.matchAll(/\s(?:href|src)\s*=\s*["']([^"']+)["']/gi)) targets.push(m[1])
  return targets
}

function checkTarget(file, target) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) return true // external
  const hash = target.indexOf('#')
  const pathPart = (hash === -1 ? target : target.slice(0, hash)).replace(/\?.*$/, '')
  const anchor = hash === -1 ? null : target.slice(hash + 1)
  let dest = file
  if (pathPart) {
    let decoded
    try { decoded = decodeURIComponent(pathPart) } catch { return false }
    dest = decoded.startsWith('/') ? join(repo, decoded) : resolve(dirname(file), decoded)
    if (!existsSync(dest)) return false
  }
  if (anchor === null || anchor === '') return true
  if (statSync(dest).isDirectory() || extname(dest).toLowerCase() !== '.md') return true // e.g. #L10 in code
  let decodedAnchor
  try { decodedAnchor = decodeURIComponent(anchor) } catch { return false }
  return anchorsOf(dest).has(decodedAnchor)
}

const files = process.argv.length > 2 ? process.argv.slice(2).map(f => resolve(f)) : defaultFiles()
let checked = 0
const failures = []
for (const file of files) {
  if (!existsSync(file)) {
    failures.push(`${shown(file)}:0 → (file not found)`)
    continue
  }
  for (const [lineNo, line] of proseLines(readFileSync(file, 'utf8'))) {
    for (const target of linkTargets(line)) {
      checked++
      if (!checkTarget(file, target)) failures.push(`${shown(file)}:${lineNo} → ${target}`)
    }
  }
}

for (const failure of failures) console.log(failure)
if (failures.length) {
  console.error(`\n${failures.length} broken link(s) in ${files.length} file(s).`)
  process.exit(1)
}
console.log(`${checked} link(s) in ${files.length} file(s): all OK.`)
