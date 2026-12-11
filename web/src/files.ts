// Detecção de candidatos a path no texto do chat + client HTTP p/ resolvê-los
// contra o escopo do projeto no servidor (server/src/files/scope.ts).

export type FileKind = 'image' | 'pdf' | 'video' | 'audio' | 'markdown' | 'code' | 'text' | 'binary' | 'folder'
export interface ScopeResult { path: string; exists: boolean; inScope: boolean; kind?: FileKind; size?: number }

/**
 * Chave do cache de resolução (store.fileResolved). Caminho RELATIVO só faz
 * sentido dentro de um projeto — o mesmo `docs/README.md` existe num e não
 * noutro —, então a chave carrega o projeto. Absoluto e `~/` são globais.
 */
export function resolvedKey(path: string, projectId?: number): string {
  const absolute = path.startsWith('/') || path.startsWith('~/')
  return absolute || projectId === undefined ? path : `${projectId}:${path}`
}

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

export interface TextSegment { text: string; path?: string }

/**
 * Quebra o texto em segmentos, marcando os trechos que são candidatos a path.
 * Para linkificar mensagens renderizadas como TEXTO PURO (a bolha do operador,
 * que não passa por markdown/rehype) — é lá que caem os anexos, já que o envio
 * troca o token `[📎 nome]` pelo caminho do upload.
 */
export function splitCandidatePaths(text: string): TextSegment[] {
  const ranges = candidateRanges(text)
  if (ranges.length === 0) return text ? [{ text }] : []
  const out: TextSegment[] = []
  let at = 0
  for (const r of ranges) {
    if (r.start > at) out.push({ text: text.slice(at, r.start) })
    out.push({ text: text.slice(r.start, r.end), path: r.path })
    at = r.end
  }
  if (at < text.length) out.push({ text: text.slice(at) })
  return out
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = init?.body ? { 'Content-Type': 'application/json' } : undefined
  const res = await fetch(url, { headers, ...init })
  if (!res.ok) {
    if (res.status === 401) window.dispatchEvent(new Event('claudinei:unauthorized'))
    const body = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error((body as { error?: string }).error ?? res.statusText)
  }
  return res.status === 204 ? (undefined as T) : res.json()
}

/** Resolve candidatos a path contra o escopo do projeto (server-side). */
export const resolveFiles = (paths: string[], projectId?: number) =>
  req<ScopeResult[]>('/api/files/resolve', {
    method: 'POST',
    body: JSON.stringify(projectId ? { paths, projectId } : { paths }),
  })

/** URL de download/preview do conteúdo de um arquivo já resolvido em escopo. */
export const fileContentUrl = (path: string, projectId?: number): string =>
  `/api/files/content?path=${encodeURIComponent(path)}${projectId ? `&projectId=${projectId}` : ''}`

/**
 * HTML tem duas leituras: o fonte e a página. `kindOfPath` devolve 'code' para
 * ele (está certo — o fonte É código), então quem precisa da distinção pergunta
 * aqui.
 */
export const isHtmlPath = (path: string): boolean => /\.(x?html?)$/i.test(path)

/**
 * Pede ao servidor a URL da prévia RENDERIZADA de um HTML.
 *
 * Não é o content URL com outro tipo: a página precisa de uma URL que espelhe a
 * hierarquia do disco, senão todo `src`/`href` relativo dela aponta para o
 * lugar errado. Quem explica o desenho por inteiro é server/src/files/preview.ts.
 */
export const createFilePreview = (path: string, projectId?: number, interactive = false) =>
  req<{ url: string; channel?: string }>('/api/files/preview', {
    method: 'POST',
    body: JSON.stringify({ path, ...(projectId ? { projectId } : {}), ...(interactive ? { interactive: true } : {}) }),
  })

// Palpite de tipo por extensão (espelha o kindOf do servidor) — usado quando o
// resolve ainda não confirmou o path mas o clique precisa abrir o modal mesmo assim
// (o backend revalida e o modal mostra o erro amigável se não existir/sem acesso).
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico'])
// Só o que o navegador costuma tocar: .mkv, .avi e afins continuam 'binary'
// (Download), porque um player que não abre é pior que o link direto.
const VIDEO_EXT = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv'])
const AUDIO_EXT = new Set(['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus'])
const CODE_EXT = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'rb', 'java', 'c', 'h', 'cpp', 'cc', 'cs', 'php', 'swift', 'kt', 'sh', 'bash', 'zsh', 'sql', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'css', 'scss', 'less', 'html', 'xml', 'vue', 'svelte'])
const TEXT_EXT = new Set(['txt', 'log', 'csv', 'tsv', 'env', 'gitignore', 'diff', 'patch', 'text'])

// Linguagem do highlight.js pela extensão — para o preview de código colorido.
// A maioria das extensões JÁ É um alias válido do hljs (js, ts, py, rb, sh…);
// aqui só os desvios. Null = sem highlight (extensão desconhecida).
const LANG_ALIAS: Record<string, string> = {
  h: 'c', cc: 'cpp', jsonc: 'json', mjs: 'js', cjs: 'js',
  vue: 'html', svelte: 'html', zsh: 'bash', toml: 'ini',
}
export function langOfPath(path: string): string | null {
  const ext = /\.([A-Za-z0-9]{1,8})$/.exec(path)?.[1]?.toLowerCase() ?? ''
  if (!CODE_EXT.has(ext)) return null
  return LANG_ALIAS[ext] ?? ext
}

export function kindOfPath(path: string): FileKind {
  if (path.endsWith('/')) return 'folder'
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(path)
  const ext = m?.[1]?.toLowerCase() ?? ''
  if (IMAGE_EXT.has(ext)) return 'image'
  if (ext === 'pdf') return 'pdf'
  if (VIDEO_EXT.has(ext)) return 'video'
  if (AUDIO_EXT.has(ext)) return 'audio'
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  if (CODE_EXT.has(ext)) return 'code'
  if (TEXT_EXT.has(ext) || ext === '') return 'text'
  return 'binary'
}

export type TextFetch = { ok: true; text: string; hash: string | null } | { ok: false; code: number }

/**
 * Lê um arquivo de texto trazendo junto o hash do conteúdo — é ele que a
 * gravação devolve ao servidor para provar que está editando a versão que leu.
 * Sem o header (servidor antigo, resposta de cache), `hash` é null e a UI
 * mantém o arquivo só em leitura, em vez de arriscar sobrescrever às cegas.
 */
export async function fetchTextFile(url: string): Promise<TextFetch> {
  try {
    const res = await fetch(url)
    if (!res.ok) return { ok: false, code: res.status }
    return { ok: true, text: await res.text(), hash: res.headers.get('X-Content-Hash') }
  } catch {
    return { ok: false, code: 0 }
  }
}

/** Grava o arquivo. Lança Error('stale') quando o disco mudou desde a leitura. */
export const saveFileContent = (args: { path: string; projectId: number; content: string; baseHash: string }) =>
  req<{ hash: string }>('/api/files/write', { method: 'POST', body: JSON.stringify(args) })
