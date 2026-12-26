// absoluto (/...) ou ~/... com extensão (1-8 chars alfanum) no fim. O lookbehind
// (?<![\w.]) evita casar um "/" no meio de um path relativo (ex.: o "/components" de
// "src/components/App.tsx") como se fosse o início de um path absoluto novo — e o
// "/lib/" de "./lib/" ou o "/bin/x" de "../bin/x", que são relativos ao projeto.
const ABSOLUTE_RE = /(?<![\w.])(?:~\/|\/)[\w.\-+@]+(?:\/[\w.\-+@]+)*\.[A-Za-z0-9]{1,8}\b/g
// relativo com extensão no fim (sem começar em "/" nem "~/", tratados acima): ou
// com pelo menos 1 "/" no meio, ou com prefixo "./"/"../" (repetível), que fica
// no candidato — o servidor resolve `./x` e `../x` contra a raiz do projeto.
const RELATIVE_RE = /(?:(?<![\w.])(?:\.\.?\/)+[\w.\-]+(?:\/[\w.\-]+)*|\b[\w.\-]+(?:\/[\w.\-]+)+)\.[A-Za-z0-9]{1,8}\b/g
// Pastas (ou qualquer caminho SEM extensão, com "/" final opcional): as mesmas
// formas acima sem exigir a extensão. Rodam DEPOIS das de arquivo, então só
// pegam o que sobrou; quem decide se existe e é pasta é o servidor — só vira
// link o que ele confirmar. Os segmentos não contêm "/", então não há
// backtracking catastrófico.
const ABSOLUTE_DIR_RE = /(?<![\w.])(?:~\/|\/)[\w.\-+@]+(?:\/[\w.\-+@]+)*\/?/g
const RELATIVE_DIR_RE = /(?:(?<![\w.])(?:\.\.?\/)+[\w.\-]+(?:\/[\w.\-]+)*|\b[\w.\-]+(?:\/[\w.\-]+)+)\/?/g
// URLs completas — mascaradas antes de rodar as regexes acima, senão
// "https://site.com/logo.png" casaria como "/site.com/logo.png".
const URL_RE = /\b(?:https?|ftp):\/\/\S+/gi

export interface PathRange { start: number; end: number; path: string }

/**
 * Candidatos a path COM posição, em ordem e sem sobreposição. É o detector
 * único: a bolha do operador (splitCandidatePaths) e o markdown
 * (rehypeFilePaths) cortam o texto pelas MESMAS faixas.
 */
export function candidateRanges(text: string): PathRange[] {
  if (!text) return []
  // Mascara URLs preservando o comprimento/índices, pra não interferir nos matches
  // de path ao redor e evitar reconstruir offsets manualmente.
  const masked = text.replace(URL_RE, (m) => ' '.repeat(m.length))

  const ranges: PathRange[] = []
  // Referências inseridas pelo @!: JSON string de um relativo explícito. Assim
  // README, .env, Unicode, espaços, aspas e barras invertidas continuam um único
  // caminho exato, sem depender do cache efêmero dos anexos de upload.
  for (const m of masked.matchAll(/"\.\/(?:[^"\\\r\n]|\\.)*"/g)) {
    try {
      const path: unknown = JSON.parse(m[0])
      if (typeof path === 'string' && path.length > 2) ranges.push({ start: m.index, end: m.index + m[0].length, path })
    } catch { /* aspas digitadas incompletas não formam referência */ }
  }
  const overlaps = (start: number, end: number) => ranges.some((r) => start < r.end && end > r.start)
  for (const m of masked.matchAll(ABSOLUTE_RE)) {
    if (overlaps(m.index, m.index + m[0].length)) continue
    ranges.push({ start: m.index, end: m.index + m[0].length, path: m[0] })
  }

  for (const m of masked.matchAll(RELATIVE_RE)) {
    const start = m.index
    const end = start + m[0].length
    // Descarta o "docs/notas.md" residual de dentro de um "~/docs/notas.md" já achado
    // (mesma lógica pro "home/user/a.ts" dentro de "/home/user/a.ts").
    if (overlaps(start, end)) continue
    ranges.push({ start, end, path: m[0] })
  }

  for (const re of [ABSOLUTE_DIR_RE, RELATIVE_DIR_RE]) {
    for (const m of masked.matchAll(re)) {
      // "." e "-" soltos no fim são pontuação da frase ("veja src/components.").
      const path = m[0].replace(/[.-]+$/, '')
      const start = m.index
      const end = start + path.length
      if (path === '/' || path === '~/' || overlaps(start, end)) continue
      ranges.push({ start, end, path })
    }
  }

  return ranges.sort((a, b) => a.start - b.start)
}

/** Extrai candidatos a path de arquivo de um texto livre (mensagens de chat). */
export function extractCandidatePaths(text: string): string[] {
  return [...new Set(candidateRanges(text).map((r) => r.path))]
}

// Atributos entre aspas podem conter espaços, chaves e caracteres de Markdown.
// Só o path é um destino. Nenhum atributo da mensagem vira HTML ou URL.
const directive = /:codex-file-citation\{((?:[^{}"'\r\n]|"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*')*)\}/g
const attribute = /\s*([\w-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s"']+))/y

function localPath(attrs: string): string | undefined {
  let path: string | undefined
  attribute.lastIndex = 0
  while (attribute.lastIndex < attrs.length) {
    const match = attribute.exec(attrs)
    if (!match) return
    if (match[1] !== 'path') continue
    if (path !== undefined) return
    path = (match[2] ?? match[3] ?? match[4]).replace(/\\(["'\\])/g, '$1')
  }
  if (!path?.trim() || /[\x00-\x1f]/.test(path) || /^\s*(?:[a-z][\w+.-]*:|\/\/)/i.test(path)) return
  return path
}

export type Directive = PathRange & { followup?: { label: string; prompt: string } }
export const followup = /:codex-followup\[((?:[^\]\\\r\n]|\\.)+)\]\{\s*prompt\s*=\s*(?:"((?:[^"\\\r\n]|\\.)*)"|'((?:[^'\\\r\n]|\\.)*)')\s*\}/g

export function fileCitations(text: string) {
  const ranges = new Map<number, Directive>()
  const spans: Directive[] = []
  for (const match of text.matchAll(followup)) {
    const start = match.index!
    const label = match[1].replace(/\\([\]\\])/g, '$1').trim()
    const prompt = (match[2] ?? match[3]).replace(/\\(["'\\])/g, '$1').trim()
    if (label && prompt && prompt.length <= 12000) spans.push({ start, end: start + match[0].length, path: '', followup: { label, prompt } })
  }
  text.replace(directive, (raw, attrs: string, start: number) => {
    const path = localPath(attrs.trim())
    if (!path) return raw
    spans.push({ start, end: start + raw.length, path })
    return raw
  })
  let plain = '', offset = 0
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    if (span.start < offset) continue
    ranges.set(span.start, span)
    plain += text.slice(offset, span.start) + ' '
    offset = span.end
  }
  return { ranges, plain: plain + text.slice(offset) }
}

// href de link markdown que NÃO é web (http/mailto/âncora) é candidato a arquivo
// local. O Codex também usa sandbox:/caminho para documentos gerados.
// Só aceitamos sandbox com caminho absoluto e sem autoridade (host).
export const localProtocol = /^(?:file:|sandbox:(?=\/(?:\/\/)?[^/]))/i
export const isWebHref = (h: string) => /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(h) && !localProtocol.test(h)
// Limpa o href pro resolve/modal: tira file://, ./ e sufixo de linha(:coluna) —
// agentes linkam "arquivo.md:12", e o arquivo real não tem o :12.
export const normalizeHref = (h: string) => {
  let p = h.replace(localProtocol, '').replace(/^\/\//, '')
  try { p = decodeURIComponent(p) } catch { /* href malformado: usa cru */ }
  return p.replace(/^\.\//, '').replace(/:\d+(?::\d+)?$/, '')
}

// hrefs dos links markdown do texto cru ([rótulo](href)) — o rehypeFilePaths pula
// texto dentro de <a>, então esses paths precisam entrar no lote do resolve por aqui.
export function linkHrefCandidates(text: string): string[] {
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)]
    .map((m) => m[1])
    .filter((h) => !isWebHref(h))
    .map(normalizeHref)
}
