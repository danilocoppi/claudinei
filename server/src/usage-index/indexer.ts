import { constants as bufferConstants } from 'node:buffer'
import { promises as fsp, type Stats, type Dirent } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { createCodexParser, readClaudeLine, readClaudePluginUses, type CodexParser, type PluginUse } from './readers.js'
import { usageKeyHash, INDEX_EXTRAS_VERSION, type ClaudeDetail, type FileState, type UsageEngine, type UsageIndexStore, type UsageRow } from './store.js'

export interface IndexStatus {
  running: boolean; filesDone: number; filesTotal: number; lastPassAt: string | null
  /** Arquivos do Claude com a leitura de usos de plugin completa (o backfill), sobre o total indexado. */
  pluginBackfill: { done: number; total: number }
  /** Arquivos do Claude com o detalhe (principal/subagente, frio, gravação por validade) completo. */
  claudeDetail: { done: number; total: number }
}

export interface UsageIndexerDeps {
  store: UsageIndexStore
  claudeProjectsDir: string
  codexSessionsDir: string
  sliceBytes?: number
  sliceMs?: number
  yieldNow?: () => Promise<void>
  log?: (msg: string) => void
}

export interface UsageIndexer {
  runPass(): Promise<void>
  start(intervalMs?: number): void
  stop(): Promise<void>
  status(): IndexStatus
}

const CHUNK = 1024 * 1024
const NEWLINE = 10

// Os mesmos filtros baratos dos leitores, aplicados nos bytes: uma linha que não
// os contém nem chega a virar string (as linhas de ferramenta podem ter megabytes).
const CLAUDE_MARK = Buffer.from('"type":"assistant"')
// Mensagem da pessoa com comando digitado (`/<plugin>:<comando>`), para os usos de plugin.
const COMMAND_MARK = Buffer.from('<command-name>')
/** Gravação mínima para um pedido contar como regravação do contexto (cache expirado). */
const COLD_MIN_WRITE = 30_000
const CODEX_MARKS = [Buffer.from('"session_meta"'), Buffer.from('"turn_context"'), Buffer.from('"token_count"')]

interface Target { path: string; engine: UsageEngine }
interface Located extends Target { info: Stats; identity: string }
interface Pass { aborted: boolean; failed: boolean }
type Hit = { key?: string; row: UsageRow }

function errCode(e: unknown): string {
  const code = (e as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' ? code : e instanceof Error ? e.name : 'erro'
}

/**
 * Falha do banco do índice. Ela derruba a passada (o `start` registra e tenta de novo no
 * próximo relógio), porque se repetiria em todos os arquivos. Qualquer outro erro dentro de
 * um arquivo (sistema de arquivos, decodificação, leitor) só pula aquele arquivo.
 */
class StoreFailure extends Error {
  constructor(readonly original: unknown) {
    super('falha no banco do índice de uso')
  }
}

function inStore<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    throw new StoreFailure(e)
  }
}

/**
 * Indexador incremental dos históricos JSONL do Claude e do Codex.
 * Lê só o que cresceu desde a última passada, em fatias de `sliceBytes` ou `sliceMs`
 * (o orçamento vale para a passada inteira, somando arquivos), grava cada fatia de um
 * arquivo num único `commitSlice` e cede o laço de eventos entre as fatias.
 */
export function createUsageIndexer(deps: UsageIndexerDeps): UsageIndexer {
  const { store } = deps
  const sliceBytes = Math.max(1, deps.sliceBytes ?? 1024 * 1024)
  const sliceMs = deps.sliceMs ?? 12
  const yieldNow = deps.yieldNow ?? (() => new Promise<void>((r) => setImmediate(r)))
  const log = deps.log ?? ((msg: string) => console.log(msg))

  const st: Omit<IndexStatus, 'pluginBackfill' | 'claudeDetail'> = { running: false, filesDone: 0, filesTotal: 0, lastPassAt: null }
  let current: Promise<void> | null = null
  let currentPass: Pass | null = null
  let timer: NodeJS.Timeout | null = null
  // Arquivos gravados na passada em curso: sem nenhum, a passada rápida não vai para o log.
  let updated = 0

  // Uma falha que se repete (arquivo ou pasta sem permissão) vai para o log uma vez por
  // caminho e código enquanto o processo vive, e não a cada passada de 10 min.
  const reported = new Set<string>()
  const logOnce = (path: string, code: string, msg: string): void => {
    const key = `${path}\u0000${code}`
    if (reported.has(key)) return
    reported.add(key)
    log(msg)
  }

  // Orçamento da fatia em curso, acumulado entre arquivos.
  let usedBytes = 0
  let sliceStart = 0
  const spent = (): boolean => usedBytes >= sliceBytes || performance.now() - sliceStart >= sliceMs
  const resetBudget = (): void => { usedBytes = 0; sliceStart = performance.now() }
  /** Cede o laço e abre uma fatia nova; devolve true se a passada foi interrompida. */
  async function cede(pass: Pass): Promise<boolean> {
    await yieldNow()
    resetBudget()
    return pass.aborted
  }

  async function readDir(dir: string, pass: Pass): Promise<Dirent[]> {
    try {
      const entries = await fsp.readdir(dir, { withFileTypes: true })
      return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    } catch (e) {
      const code = errCode(e)
      if (code !== 'ENOENT') {
        pass.failed = true
        logOnce(dir, code, `uso: pasta ignorada ${dir}: ${code}`)
      }
      return []
    }
  }

  /** Todo `*.jsonl` sob `dir`, recursivamente; links simbólicos não são seguidos. */
  async function walk(dir: string, engine: UsageEngine, out: Target[], pass: Pass): Promise<boolean> {
    for (const ent of await readDir(dir, pass)) {
      const p = join(dir, ent.name)
      if (ent.isDirectory()) {
        if (await walk(p, engine, out, pass)) return true
      } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
        out.push({ path: p, engine })
      }
    }
    return spent() && (await cede(pass))
  }

  /** Lista os arquivos da passada; null se ela foi interrompida no meio. */
  async function discover(pass: Pass): Promise<Target[] | null> {
    const out: Target[] = []
    // Claude: <projetos>/*/*.jsonl e, na pasta de cada sessão, só subagents/ (recursivo).
    for (const proj of await readDir(deps.claudeProjectsDir, pass)) {
      if (!proj.isDirectory()) continue
      const projDir = join(deps.claudeProjectsDir, proj.name)
      for (const ent of await readDir(projDir, pass)) {
        if (ent.isFile() && ent.name.endsWith('.jsonl')) out.push({ path: join(projDir, ent.name), engine: 'claude' })
        else if (ent.isDirectory() && (await walk(join(projDir, ent.name, 'subagents'), 'claude', out, pass))) return null
      }
      if (spent() && (await cede(pass))) return null
    }
    // Codex: todo *.jsonl sob a pasta de sessões.
    if (await walk(deps.codexSessionsDir, 'codex', out, pass)) return null
    return out
  }

  // Conferir um trecho da última linha consumida quando o arquivo crescer.
  // Um corte seguido de crescimento pode passar do offset sem mudar o inode.
  const anchorBytes = 4096
  const anchorFor = (line: Buffer) => usageKeyHash(line.subarray(-anchorBytes).toString('base64')).toString()
  async function matchesAnchor(saved: FileState) {
    if (!saved.anchor || !saved.offset) return true
    const fh = await fsp.open(saved.path, 'r')
    try {
      const len = Math.min(anchorBytes + 1, saved.offset)
      const bytes = Buffer.allocUnsafe(len)
      const { bytesRead } = await fh.read(bytes, 0, len, saved.offset - len)
      if (bytesRead !== len || bytes[len - 1] !== NEWLINE) return false
      const previous = bytes.subarray(0, len - 1)
      return anchorFor(previous.subarray(previous.lastIndexOf(NEWLINE) + 1)) === saved.anchor
    } finally { await fh.close() }
  }

  /** Lê o que falta de um arquivo; devolve true se a passada foi interrompida. */
  async function indexFile(t: Located, pass: Pass): Promise<boolean> {
    const { size, mtimeMs } = t.info
    let saved = inStore(() => store.file(t.path))
    // Os usos de plugin já foram lidos de tudo antes do offset? (arquivo novo: sim, do zero)
    const pluginsCurrent = t.engine !== 'claude' || !saved || (saved.pluginV ?? 0) >= INDEX_EXTRAS_VERSION
    const sameFile = !saved?.identity || t.identity === saved.identity
    const sameTime = saved?.mtimeMs === (saved?.identity ? mtimeMs : Math.floor(mtimeMs))
    if (saved && pluginsCurrent && sameFile && saved.size === size && sameTime) return false
    // Arquivo reescrito: o que veio dele só é apagado logo antes do primeiro commit, depois
    // de abrir e ler o arquivo novo. Se ele sumir ou não abrir, os números antigos ficam.
    let resetPending = false
    if (saved && (!sameFile || size < saved.offset || mtimeMs < saved.mtimeMs ||
      (size === saved.size && !sameTime) || !await matchesAnchor(saved))) {
      resetPending = true
      saved = undefined
    }
    const codex: CodexParser | null = t.engine === 'codex' ? createCodexParser(saved?.parser, t.identity) : null
    let offset = saved?.offset ?? 0 // byte logo depois da última linha completa consumida
    // Backfill dos usos de plugin: relê do começo; os tokens já contados caem no dedupe por chave.
    const backfill = !!saved && !pluginsCurrent
    if (backfill) offset = 0
    const keptPluginV = backfill ? saved?.pluginV ?? 0 : INDEX_EXTRAS_VERSION
    let anchor = saved?.anchor
    let hits: Hit[] = []
    let uses: PluginUse[] = []
    let details: ClaudeDetail[] = []
    let hadRequest = !backfill && (saved?.hadRequest ?? offset > 0)
    let touched = false // já contado em `updated` nesta passada
    const commit = (final: boolean): void => {
      // Uma fatia intermediária grava `size` = offset: se a passada parar aqui, o arquivo
      // não parece inalterado na próxima e a leitura continua do offset.
      if (resetPending && !final && !hits.length && !uses.length) return
      const state: FileState = {
        identity: t.identity, anchor, hadRequest, complete: final,
        path: t.path, engine: t.engine, size: final ? size : offset, mtimeMs, offset, parser: codex ? codex.state() : null,
        pluginV: final ? INDEX_EXTRAS_VERSION : keptPluginV,
      }
      const batch = hits
      const pluginBatch = uses
      const detailBatch = details
      hits = []
      uses = []
      details = []
      if (!touched) updated++
      touched = true
      inStore(() => {
        store.commitSlice(state, batch, pluginBatch, detailBatch, resetPending)
        resetPending = false
      })
    }
    const handle = (line: Buffer): void => {
      // Uma linha maior que a maior string do V8 nem pode ser decodificada: fica de fora.
      if (line.length > bufferConstants.MAX_STRING_LENGTH) {
        log(`uso: linha grande demais ignorada em ${t.path} (${line.length} bytes)`)
        return
      }
      if (codex) {
        if (!CODEX_MARKS.some((m) => line.includes(m))) return
        const row = codex.feed(line.toString('utf8'))
        if (row) hits.push({ key: row.eventKey, row })
      } else {
        const isAssistant = line.includes(CLAUDE_MARK)
        if (!isAssistant && !line.includes(COMMAND_MARK)) return
        const text = line.toString('utf8')
        if (isAssistant) {
          const hit = readClaudeLine(text)
          if (hit) {
            hits.push(hit)
            const r = hit.row
            const write = r.cacheWrite
            const kind = r.origin ?? 'unknown'
            details.push({
              native:r.native, anchor:r.anchor,
              flags: r.flags, reasoning: r.reasoning, writeUnknown: hit.writeUnknown,
              key: hit.key, hour: r.hour, cwd: r.cwd, model: r.model, kind,
              cold: kind === 'main' && hadRequest && write >= COLD_MIN_WRITE && write > r.cacheRead,
              input: r.input, output: r.output, cacheRead: r.cacheRead, write5m: hit.write5m, write1h: hit.write1h,
            })
            hadRequest = true
          }
        }
        for (const u of readClaudePluginUses(text)) uses.push(u)
      }
    }

    if (offset < size || resetPending || backfill) {
      const fh = await fsp.open(t.path, 'r')
      try {
        let pos = offset
        let pending: Buffer[] = [] // pedaços de uma linha que ainda não terminou
        while (pos < size) {
          const want = Math.min(CHUNK, size - pos, Math.max(1, sliceBytes - usedBytes))
          const chunk = Buffer.allocUnsafe(want)
          const { bytesRead } = await fh.read(chunk, 0, want, pos)
          if (bytesRead === 0) throw new Error('arquivo mudou durante a leitura')
          pos += bytesRead
          usedBytes += bytesRead
          const data = chunk.subarray(0, bytesRead)
          const lastNewline = data.lastIndexOf(NEWLINE)
          let start = 0
          for (let nl = data.indexOf(NEWLINE, start); nl !== -1; nl = data.indexOf(NEWLINE, start)) {
            const piece = data.subarray(start, nl)
            const line = pending.length ? Buffer.concat([...pending, piece]) : piece
            pending = []
            offset += line.length + 1
            handle(line)
            // Um único MB de contadores curtos também pode encher a transação.
            const full = hits.length + uses.length >= 256
            if (full || nl === lastNewline) anchor = anchorFor(line)
            if (full && offset < size) {
              commit(false)
              if (await cede(pass)) return true
            }
            start = nl + 1
          }
          if (start < data.length) pending.push(data.subarray(start))
          if (pos < size && spent()) {
            commit(false)
            if (await cede(pass)) return true
          }
        }
      } finally {
        await fh.close()
      }
    }
    commit(true)
    return false
  }

  async function pass(p: Pass): Promise<void> {
    const t0 = performance.now()
    st.running = true
    st.filesDone = 0
    st.filesTotal = 0
    updated = 0
    resetBudget()
    try {
      const targets = await discover(p)
      if (!targets) return
      st.filesTotal = targets.length
      // Arquivos do Claude ainda no disco nesta passada. No fim, só os pendentes da releitura que
      // SUMIRAM saem da conta; um erro passageiro (EACCES, EMFILE) deixa o arquivo para a próxima.
      const present = new Set<string>()
      for (const t of targets) if (t.engine === 'claude') present.add(t.path)
      // Localizar arquivos girados antes de substituir o caminho que ocupavam.
      const located: Located[] = []
      const identities = new Set<string>()
      for (const target of targets) {
        try {
          const info = await fsp.stat(target.path)
          if (!info.isFile()) continue
          const identity = info.ino ? [target.engine, info.dev, info.ino, info.birthtimeMs].join(':') : target.path
          if (identities.has(identity)) continue
          identities.add(identity)
          inStore(() => store.moveIfRenamed(identity, target.path))
          located.push({ ...target, info, identity })
        } catch (e) {
          if (e instanceof StoreFailure) throw e.original
          p.failed = true
          logOnce(target.path, errCode(e), `uso: arquivo ignorado ${target.path}: ${errCode(e)}`)
          st.filesDone++
        }
        if (spent() && (await cede(p))) return
      }
      // Só recuperar arquivos ausentes após uma descoberta sem erro. Copiar
      // também as chaves antes de ler eventuais cópias em outros caminhos.
      if (!p.failed) {
        const paths = new Set(targets.map(t => t.path))
        let cursor = 0
        for (;;) {
          const page = store.legacyPage(cursor)
          if (!page.length) break
          for (const { id, path } of page) {
            if (!paths.has(path)) store.preserveMissing(id, path)
            cursor = id
            if (spent() && (await cede(p))) return
          }
        }
      }
      for (const t of located) {
        try {
          if (await indexFile(t, p)) return
        } catch (e) {
          if (e instanceof StoreFailure) throw e.original
          p.failed = true
          // Só o caminho e o código (ou o nome) do erro: a mensagem pode trazer texto da linha.
          const code = errCode(e)
          logOnce(t.path, code, `uso: arquivo ignorado ${t.path}: ${code}`)
        }
        st.filesDone++
        if (spent() && (await cede(p))) return
      }
      inStore(() => store.closePluginBackfill(present))
      if (!p.failed && !p.aborted) store.publishCompletePass()
      st.lastPassAt = new Date().toISOString()
      // Passada sem nada novo e rápida (a de quase todo relógio de 10 min) não vai para o log.
      const ms = Math.round(performance.now() - t0)
      if (updated > 0 || ms > 1000) {
        log(`uso: passada do índice concluída (${targets.length} arquivos, ${updated} atualizados, ${ms} ms)`)
      }
    } finally {
      st.running = false
    }
  }

  /**
   * Uma passada por vez. Se a atual já foi interrompida por `stop()`, a nova espera ela
   * sair e só então começa; chamadas seguintes recebem essa mesma passada nova.
   */
  function runPass(): Promise<void> {
    if (current && currentPass && !currentPass.aborted) return current
    const p: Pass = { aborted: false, failed: false }
    const run = current
      ? current.catch(() => {}).then(() => (p.aborted ? undefined : pass(p)))
      : pass(p)
    const tracked: Promise<void> = run.finally(() => {
      if (current === tracked) {
        current = null
        currentPass = null
      }
    })
    current = tracked
    currentPass = p
    return tracked
  }

  function tick(): void {
    if (current && currentPass && !currentPass.aborted) return
    runPass().catch((e) => log(`uso: passada do índice falhou: ${errCode(e)}`))
  }

  return {
    runPass,
    start(intervalMs = 600_000): void {
      if (timer) return
      timer = setInterval(tick, intervalMs)
      timer.unref()
      tick()
    },
    async stop(): Promise<void> {
      if (timer) clearInterval(timer)
      timer = null
      if (!current) return
      if (currentPass) currentPass.aborted = true
      await current.catch(() => {})
    },
    status(): IndexStatus {
      let pluginBackfill = { done: 0, total: 0 }
      let claudeDetail = { done: 0, total: 0 }
      try {
        pluginBackfill = store.pluginBackfill()
        claudeDetail = store.claudeDetailProgress()
      } catch { /* banco indisponível: o status não quebra */ }
      return { ...st, pluginBackfill, claudeDetail }
    },
  }
}
