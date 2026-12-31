/** Análise local de indícios. Índices UTF-16, fim exclusivo. */
export const PASTE_SCAN_LIMIT = 3 * 1024 * 1024
const MAX_RANGES = 1024
const MAX_CANDIDATES = 250_000

const providers = {
  anthropic: /sk-ant-[\w-]{16,}/,
  openai: /sk-(?:proj-|svcacct-|admin-)?[\w-]{20,}/,
  github: /(?:gh[pousr]_|github_pat_)[\w-]{20,}/,
  gitlab: /gl(?:pat|rt|dt|ptt)-[\w-]{16,}/,
  aws: /(?:AKIA|ASIA)[A-Z0-9]{16}(?!\w)/,
  google: /(?:AIza[\w-]{35}|GOCSPX-[\w-]{16,}|ya29\.[\w.-]{16,})/,
  slack: /(?:xox[baprscde]-|xapp-)[\w-]{16,}|(?:https?:\/\/|(?<!\/\/))hooks\.slack\.com\/services\/[\w-]+\/[\w-]+\/[\w-]{12,}/,
}
export type CredentialType = keyof typeof providers | 'assignment' | 'url' | 'jwt' | 'privateKey'
export type CredentialRange = { start: number; end: number; type: CredentialType }
export interface PasteAnalysis {
  ranges: CredentialRange[]
  /** Sem os trechos reconhecidos. Em análise parcial, só linhas completas já verificadas. */
  text: string
  partial: boolean
}

// Consumir o primeiro segmento de uma vez evita recomeçar em cada "eyJ" dentro dele.
const formats = {
  jwt: /eyJ[\w-]{5,}/,
  url: /:\/\/[^\s:@/?#"'<>]*:/,
  privateKey: /-----BEGIN (?:[A-Z0-9 ]{1,32} )?PRIVATE KEY(?: BLOCK)?-----(?=\s*[A-Za-z0-9+/]{16})/,
}
const imageData = /data:image\/[\w.+-]{1,48};base64,[A-Za-z0-9+/]+=*/
const named = (patterns: Record<string, RegExp>) =>
  Object.entries(patterns).map(([name, pattern]) => `(?<${name}>${pattern.source})`).join('|')
const known = [imageData.source, named(formats), '(?<![\\w-])(?:' + named(providers) + ')'].join('|')

// Os segmentos independem do provedor, ambiente e posição no nome.
const credential = /(?:^|_)(?:(?:pg|db)?pass(?:word|wd|phrase)?|pwd|senha|contraseña|token|secret|(?:api|access|private|signing)_?key|chave|credencial|credentials|authorization|pin)(?=_|$)/
const metadata = /(?:^|_)(?:count|type|name|policy|length|limit|size|id|format|label|field|path|ttl|expires|enabled|version)(?:_|$)/
function assignmentKind(raw: string) {
  const name = raw.replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-zñ\d])([A-Z])/g, '$1_$2').toLowerCase().replace(/[.-]/g, '_').replace(/\d+(?=_|$)/g, '')
  if (/(?:^|_)page_token(?:_|$)/.test(name)) return
  const word = credential.exec(name)
  if (word) {
    // Um sufixo também pode descrever a política, o contador ou o nome de uma preferência.
    const ambiguous = metadata.test(name) || word.index + word[0].length < name.length || /(?:^|_)pin$/.test(name)
    return ambiguous ? 'weak' : 'strong'
  }
  if (name.endsWith('_key')) return 'weak'
}
function randomLooking(value: string) {
  if (value.length < 12 || /\s|['"]\)\??\./.test(value)) return false
  if (/^[\p{L}_]+(?:[.:][\p{L}_]+)+$/u.test(value)) return false
  const mixed = /[a-z]/.test(value) && /[A-Z]/.test(value)
  return (mixed && (/\d/.test(value) || value.length >= 24)) ||
    (value.length >= 20 && /\d/.test(value) && /[a-zA-Z]/.test(value))
}
const example = /^(?:x+|\*+|\.+|sk-(?:proj-|ant-|svcacct-)?\.*|<[^>]*>|\$\{?[A-Z_]\w*\}?|(?:your|sua|seu)[-_ ].*|changeme|password|example|placeholder|data:image\/.*|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/i
const masked = /^(?:[\w-]{1,24}[-_]|AIza|AKIA|ASIA)x{8,}$/i
const template = /^(?:\$?\{\{|\$\{|\[redacted\]?|@\w+$|\{[\w.]+\}?$|AKIA(?:IOSFODNN7)EXAMPLE$|same-origin$|current-password$)/i
const branchName = /^sk-[a-z]+(?:-[a-z]+)+$/
const expression = /^(?:\$\(|`\$\{|\/\^|\([a-zA-Z_$]+[:.]|[\w$]+(?:\??\.[\w$]+){2,}$|[a-zA-Z_$]+\.[a-zA-Z_$]+$|(?:process|import\.meta)\.env\.|(?:[A-Za-z]:)?[\\/][^\s]*[\\/][^\s\\/]+\.\w+$)/
const callOrIndex = /^[\w$]+(?:\??\.[\w$]+)*(?:\?\.)?([([])/
function looksReal(value: string, literal: boolean) {
  if (value.startsWith('$(') || (!literal && /^(?:\(\(|[\w$]+\?\.[\w$]+$)/.test(value))) return false
  if (literal && /['"]\.\w+\(/.test(value)) return false
  if (value.length < 8 || example.test(value) || masked.test(value) || template.test(value) || branchName.test(value)) return false
  if (!literal && expression.test(value)) return false
  if (/^[\p{L} ]+$/u.test(value) && value.includes(' ')) return false
  return value.length >= 16 || /\d|[^\p{L}\p{N}]/u.test(value)
}

// Um separador interno pode pertencer à senha. Só termina antes de espaço,
// fim de linha, fechamento da construção ou outro par nome/valor.
function boundary(text: string, at: number) {
  if (at >= text.length || /\s/.test(text[at])) return true
  if (!/[,;)}\]]/.test(text[at])) return false
  const next = text.slice(at, at + 120)
  return /^[,;)}\]]{1,4}(?:\s|$)/.test(next) || /^[,;][\\'"]*[\w.-]{1,96}[\\'"]*[ \t]*[:=]/.test(next)
}

type Budget = { remaining: number }
function valueAt(budget: Budget, text: string, start: number, kind: 'pair' | 'yaml' | 'basic'): CredentialRange | undefined {
  while (start < text.length && /[ \t]/.test(text[start])) start++
  const quote = text.startsWith('\\"', start) ? '\\"' : /^["']$/.test(text[start]) ? text[start] : ''
  start += quote.length
  let end = start
  while (end < text.length && !/[\r\n]/.test(text[end])) {
    if (--budget.remaining < 0) return
    if (quote) {
      if (text.startsWith(quote, end) && boundary(text, end + quote.length)) break
      if (text[end] === '\\' && end + 1 < text.length) end++
    } else {
      if (/\s/.test(text[end])) break
      if (/[,;)}\]]/.test(text[end]) && boundary(text, end)) break
      if (/["']/.test(text[end]) && boundary(text, end + 1)) break
    }
    end++
  }
  const value = text.slice(start, end)
  // Um colchete ou parêntese solto também pode estar no meio de uma senha.
  const open = !quote && callOrIndex.exec(value)?.[1]
  if (open) {
    const close = open === '(' ? ')' : ']'
    if (value.includes(close) || text.slice(end, end + 96).split(/[\r\n]/, 1)[0].includes(close)) return
  }
  if (kind === 'basic' && (!/^[^:\s]*:.+/.test(value) || /:\$\{?[\w]+\}?$/.test(value))) return
  if (kind === 'yaml' && !quote && /[ \t]/.test(text[end]) && !/^[ \t]*(?:#|[\r\n]|$)/.test(text.slice(end, end + 120))) return
  if (!looksReal(value, !!quote)) return
  return { start, end, type: 'assignment' }
}

function assignmentAt(budget: Budget, text: string, at: number): CredentialRange | undefined {
  if (text[at - 1] === '=' || text[at + 1] === '=') return
  let right = at
  while (right && /[ \t]/.test(text[right - 1])) right--
  if (text[at] === '=') {
    const type = /:[ \t]*(?:string[ \t]*)?$/.exec(text.slice(Math.max(0, right - 48), right))
    if (type) {
      right -= type[0].length
      while (right && /[ \t]/.test(text[right - 1])) right--
    }
  }
  const arrow = text[at + 1] === '>'
  const quote = text[right - 1]
  const quoted = quote === '"' || quote === "'"
  if (arrow && !quoted) return
  if (quoted) {
    right--
    if (text[right - 1] === '\\') right--
  }
  let left = right
  while (left && right - left <= 96 && /[\w.ñ-]/i.test(text[left - 1])) left--
  if (left === right || right - left > 96 || (quoted && text[left - 1] !== quote)) return
  const name = text.slice(left, right)
  const strength = assignmentKind(name)
  if (!strength) return
  let start = at + (arrow ? 2 : 1)
  const read = (kind: 'pair' | 'yaml') => {
    const range = valueAt(budget, text, start, kind)
    if (range && (strength === 'strong' || randomLooking(text.slice(range.start, range.end)))) return range
  }
  if (text[at] === ':' && !quoted) {
    let prev = left
    if (text.slice(left - 2, left) === '**' && text.startsWith('**', start)) {
      prev -= 2
      start += 2
    }
    while (prev && /[ \t]/.test(text[prev - 1])) prev--
    if (text.slice(prev - 2, prev) === '$' + '{') return
    const header = /^(?:authorization|x-api-key)$/i.test(name)
    if (prev && !/[\n\r{,-]/.test(text[prev - 1]) && !(header && /["']/.test(text[prev - 1]))) return
    if (/^authorization$/i.test(name)) {
      const bearer = /^[ \t]*(?:Bearer|Basic)[ \t]+/i.exec(text.slice(start, start + 128))
      if (bearer) start += bearer[0].length
    }
    return read(header ? 'pair' : 'yaml')
  }
  if (text[at] === ':') while (start < text.length && /\s/.test(text[start])) start++
  return read('pair')
}

export function detectPasteCredentials(input: string): PasteAnalysis {
  const source = input.slice(0, PASTE_SCAN_LIMIT)
  let limit = source.length
  const found: CredentialRange[] = []
  const tokens = new RegExp(known, 'g')
  const tail = /(?:\.[\w-]*\.[\w-]+\.[\w-]+\.[\w-]{8,}|\.[\w-]{2,}\.[\w-]{8,})/y
  const urlBody = /[^\s<>]*/y
  let lastAt = -1
  let candidates = 0
  for (let match; (match = tokens.exec(source));) {
    if (match[0].startsWith('data:image/')) continue
    let start = match.index
    if (++candidates > MAX_CANDIDATES) { limit = start; break }
    const type = Object.keys(match.groups!).find(name => match.groups![name]) as CredentialType
    if (type === 'privateKey') {
      const footer = match[0].replace('BEGIN', 'END')
      const close = source.indexOf(footer, tokens.lastIndex)
      tokens.lastIndex = close < 0 ? source.length : close + footer.length
    } else if (type === 'url') {
      start += 3
      const password = tokens.lastIndex
      if (password >= urlBody.lastIndex) {
        urlBody.lastIndex = password
        const body = urlBody.exec(source)![0]
        lastAt = password + body.lastIndexOf('@')
      }
      if (lastAt <= password || lastAt + 1 >= urlBody.lastIndex || !/[\w\[]/.test(source[lastAt + 1])) continue
      const value = source.slice(password, lastAt)
      // Uma porta seguida do caminho e de um e-mail na query não é um login.
      if (/^\d{1,5}[/?#]/.test(value) && /https?$/i.test(source.slice(Math.max(0, start - 8), start - 3))) continue
      if (example.test(value)) continue
      tokens.lastIndex = lastAt + 1
    } else if (type === 'jwt') {
      tail.lastIndex = tokens.lastIndex
      if (!tail.test(source)) continue
      tokens.lastIndex = tail.lastIndex
    } else if (masked.test(match[0]) || template.test(match[0]) || branchName.test(match[0])) continue
    if (found.length === MAX_RANGES) { limit = start; break }
    found.push({ start, end: tokens.lastIndex, type })
  }

  // Valores descartados podem conter outras atribuições. Limitar releituras
  // mesmo em uma linha feita só de expressões aninhadas.
  const budget = { remaining: 2 * source.length }
  const separators = /[=:]|(?<!\S)(?:--(?:password|token|api-key)|-u)[ \t]+/g
  for (let match; (match = separators.exec(source)) && match.index < limit;) {
    if (++candidates > MAX_CANDIDATES) { limit = match.index; break }
    const range = match[0][0] === '-'
      ? valueAt(budget, source, separators.lastIndex, match[0].startsWith('-u') ? 'basic' : 'pair')
      : assignmentAt(budget, source, match.index)
    if (budget.remaining < 0) { limit = match.index; break }
    if (!range) continue
    separators.lastIndex = range.end
    if (found.length === MAX_RANGES) { limit = match.index; break }
    found.push(range)
  }

  const partial = limit < input.length
  if (partial) limit = source.lastIndexOf('\n', limit - 1) + 1
  const ranges: CredentialRange[] = []
  for (const range of found.sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = ranges.at(-1)
    if (last && range.start < last.end) last.end = Math.max(last.end, range.end)
    else ranges.push(range)
  }
  const parts: string[] = []
  let cursor = 0
  for (const range of ranges) {
    if (range.start >= limit) break
    parts.push(source.slice(cursor, range.start))
    cursor = range.end
  }
  parts.push(source.slice(cursor, limit))
  return { ranges, text: parts.join(''), partial }
}
