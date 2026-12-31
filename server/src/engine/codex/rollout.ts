import { closeSync, openSync, readSync, readdirSync, statSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { parseFromTail, readPositionedTail, type PositionedLine } from '../../tail.js'
import type { HistoryPage, HistoryPageOptions, PositionedEvent } from '../../history-page.js'
import type { AgentEvent } from '../types.js'
import { eventTime, withTime } from '../event-time.js'

// O harness envia estes blocos como role:user. A autoria vem dos metadados,
// nunca de procurar tags no texto (o operador pode colar exatamente o mesmo XML).
const ENGINE_USER_CONTENT_KINDS = new Set(['plugins.recommendations', 'environments.environment_context'])

export function sessionsRoot(): string {
  return process.env.CODEX_HOME ? join(process.env.CODEX_HOME, 'sessions') : join(homedir(), '.codex', 'sessions')
}

/** Varre a árvore YYYY/MM/DD e devolve os caminhos de rollout .jsonl (mais recentes primeiro). */
function allRollouts(root: string): string[] {
  // mtime coletado NA varredura: o sort antigo chamava statSync duas vezes por
  // comparação (O(n log n) syscalls a cada request de histórico).
  const out: Array<{ path: string; mtime: number }> = []
  const walk = (dir: string) => {
    let names: string[]
    try { names = readdirSync(dir) } catch { return }
    for (const name of names) {
      const p = join(dir, name)
      try {
        const st = statSync(p)
        if (st.isDirectory()) walk(p)
        else if (name.startsWith('rollout-') && name.endsWith('.jsonl')) out.push({ path: p, mtime: st.mtimeMs })
      } catch { /* sumiu no meio */ }
    }
  }
  walk(root)
  return out.sort((a, b) => b.mtime - a.mtime).map((e) => e.path)
}

export function findRollout(root: string, threadId: string): string | null {
  return allRollouts(root).find((p) => p.includes(threadId)) ?? null
}

// Caminho do rollout por thread, para a leitura em páginas. A varredura de
// `findRollout` é síncrona e proporcional ao número de rollouts da máquina;
// paginar e buscar pedem a mesma conversa várias vezes seguidas, e repetir a
// varredura a cada pedido travaria o laço de eventos outras tantas vezes.
const rolloutCache = new Map<string, string>()

/**
 * Um revert externo pode deixar os dois arquivos no disco. Para ancorar
 * a janela, confira a árvore sem bloquear o loop nem dar stat em cada log.
 * Atualiza também o caminho que a paginação sequencial vai usar.
 */
export async function currentRollout(root: string, id: string, signal?: AbortSignal) {
  const dirs = [root]
  let newest: string | null = null
  let time = -Infinity
  for (const dir of dirs) {
    signal?.throwIfAborted()
    const entries = await readdir(dir, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return []
      throw err
    })
    for (const entry of entries) {
      if (entry.isDirectory()) dirs.push(join(dir, entry.name))
      else if (entry.isFile() && entry.name.startsWith('rollout-') && entry.name.endsWith('.jsonl') && entry.name.includes(id)) {
        const file = join(dir, entry.name)
        const info = await stat(file).catch(() => null)
        if (info && info.mtimeMs > time) { time = info.mtimeMs; newest = file }
      }
    }
  }
  const key = `${root}\0${id}`
  if (newest) rolloutCache.set(key, newest)
  else rolloutCache.delete(key)
  return newest
}

/**
 * `findRollout` com memória: confere o caminho guardado com um `stat`
 * assíncrono e só varre de novo se o arquivo sumiu. Só guarda achados — um
 * thread sem rollout ainda pode ganhar um no próximo turno.
 */
export async function findRolloutCached(root: string, threadId: string): Promise<string | null> {
  const chave = `${root}\0${threadId}`
  const guardado = rolloutCache.get(chave)
  if (guardado) {
    try { await stat(guardado); return guardado } catch { rolloutCache.delete(chave) }
  }
  const achado = findRollout(root, threadId)
  if (achado) rolloutCache.set(chave, achado)
  return achado
}

/**
 * Esquece o caminho guardado do thread. O `thread/revert` passa a conversa para
 * um rollout novo (`…-<id>_<novo id>.jsonl`) e deixa o antigo no disco: sem
 * isto, o `stat` do cache acharia o antigo e o histórico mostraria os turnos
 * desfeitos.
 */
export function forgetRollout(root: string, threadId: string): void {
  rolloutCache.delete(`${root}\0${threadId}`)
}

/**
 * Normaliza um rollout do Codex (response_item da Responses API) para AgentEvent[].
 *
 * Lê pela CAUDA: uma sessão longa deste projeto chegou a 5,5 GB de rollout, e
 * `readFile` recusa acima de 2 GiB — o histórico da tela vinha vazio, sem aviso.
 * Ver src/tail.ts.
 */
export function parseRollout(file: string): Promise<AgentEvent[]> {
  return parseFromTail(file, parseRolloutText)
}

export function parseRolloutText(text: string): AgentEvent[] {
  const events: AgentEvent[] = []
  const estado: EstadoRollout = {}
  for (const line of text.split('\n')) parseRolloutLine(line, estado, (e) => events.push(e))
  return events
}

/**
 * O mesmo parser, linha a linha, com o byte de cada linha no evento. O
 * `preTokens` atravessa a janela inteira, como no texto: o token_count que
 * precede um `compacted` costuma estar algumas linhas antes dele.
 */
export function parseRolloutLines(lines: PositionedLine[]): PositionedEvent[] {
  const events: PositionedEvent[] = []
  const estado: EstadoRollout = {}
  for (const { text, pos } of lines) parseRolloutLine(text, estado, (e) => events.push({ ...e, pos }))
  return events
}

/** Uma página do rollout: os eventos antes de `opts.before`, de trás para a frente. */
export async function readRolloutPage(file: string, opts: HistoryPageOptions, tools=false): Promise<HistoryPage> {
  const r = await readPositionedTail(file, rolloutWindowParser(tools), { ...opts, firstChunkBytes: opts.firstChunkBytes ?? 768 * 1024 })
  return { events: r.items, start: r.start, atStart: r.atStart }
}

export function rolloutWindowParser(tools=false) {
  // Apenas a primeira compactação de um bloco pode depender de um
  // token_count do bloco anterior. Um token_count inválido também encerra
  // a busca. O estado é privado de cada leitura, inclusive sob concorrência.
  let pending: { pre_tokens?: number } | undefined
  const forward: EstadoRollout = {}
  const parse = (lines: PositionedLine[], backwards = true) => {
    const events: PositionedEvent[] = []
    const state: EstadoRollout = backwards ? {} : forward
    let first: typeof pending
    for (const { text, pos } of lines) {
      parseRolloutLine(text, state, e => {
        if (e.kind === 'system' && e.subtype === 'compact_boundary' && !('preTokens' in state)) {
          first = (e.raw as { compact_metadata: { pre_tokens?: number } }).compact_metadata
        }
        events.push({ ...e, pos })
      },tools)
    }
    if (backwards && 'preTokens' in state) {
      // O trecho à esquerda é lido antes de continuar à direita do alvo.
      if (!('preTokens' in forward)) forward.preTokens = state.preTokens
      if (pending) pending.pre_tokens = state.preTokens
      pending = first
    }
    return events
  }
  return parse
}

/** Estado que passa de uma linha para a outra: os tokens antes da compactação. */
interface EstadoRollout { preTokens?: number }

function parseRolloutLine(line: string, estado: EstadoRollout, push: (e: AgentEvent) => void, tools=false): void {
  const s = line.trim(); if (!s) return
  let o: any; try { o = JSON.parse(s) } catch { return }
  // A hora é da linha: o `raw` da compactação, montado aqui, não a tem.
  const emit = (e: AgentEvent) => push(withTime(e, eventTime(o)))
  if (o.type === 'event_msg' && o.payload?.type === 'token_count') {
    const n = o.payload.info?.last_token_usage?.total_tokens
    estado.preTokens = typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined
  }
  if (o.type === 'compacted') {
    emit({ kind: 'system', subtype: 'compact_boundary', raw: { compact_metadata: { pre_tokens: estado.preTokens } } })
    estado.preTokens = undefined
  }
  if (o.type !== 'response_item') return
  const p = o.payload
  if (p?.type === 'message') {
    const role = p.role ?? 'user'
    const text = (Array.isArray(p.content) ? p.content : []).map((c: any) => c.text ?? '').join('')
    // O rollout também guarda instruções internas (skills, permissões etc.).
    // Preserva o papel original e sinaliza a autoria sem adulterar o raw.
    const kinds: unknown = p.internal_chat_message_metadata_passthrough?.content_item_kinds
    const injectedUser = role === 'user' && Array.isArray(kinds) && kinds.length > 0 &&
      kinds.every((kind) => ENGINE_USER_CONTENT_KINDS.has(kind))
    const fromEngine = role === 'developer' || role === 'system' || injectedUser
    if (text) emit({
      kind: role === 'assistant' ? 'assistant' : 'user',
      message: { role, content: [{ type: 'text', text }] },
      ...(fromEngine ? { fromEngine: true } : {}), raw: o,
    })
  } else if (p?.type === 'reasoning') {
    const text = p.summary?.map?.((s: any) => s.text ?? '').join('') ?? p.text ?? ''
    if (text) emit({ kind: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: text }] } as never, raw: o })
  }
  // A busca ampla pode incluir ferramentas. A prévia e o Ctrl+F permanecem iguais.
  if(tools && typeof p?.call_id==='string'){
    if(p.type==='function_call'||p.type==='custom_tool_call')
      emit({kind:'assistant',message:{role:'assistant',content:[{type:'tool_use',id:p.call_id,input:p.arguments??p.input}]},raw:o})
    if(p.type==='function_call_output'||p.type==='custom_tool_call_output')
      emit({kind:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:p.call_id,content:p.output}]},raw:o})
  }
}

// Lê só o início do arquivo: o session_meta é a 1ª linha e o rollout inteiro
// pode ter vários MB — ler tudo era o maior custo da busca por cwd.
function readFirstLine(file: string): string | null {
  let fd: number
  try { fd = openSync(file, 'r') } catch { return null }
  try {
    // Os metadados podem incluir instruções com dezenas de KiB. Junte os
    // bytes antes de decodificar para não quebrar caracteres na fronteira.
    const chunks: Buffer[] = []
    let size = 0
    while (size < 1024 * 1024) {
      const buf = Buffer.allocUnsafe(8192)
      const n = readSync(fd, buf, 0, buf.length, size)
      if (!n) break
      const part = buf.subarray(0, n)
      const nl = part.indexOf(10)
      chunks.push(nl < 0 ? part : part.subarray(0, nl))
      if (nl >= 0 || n < buf.length) break
      size += n
    }
    return Buffer.concat(chunks).toString('utf8')
  } catch { return null } finally { closeSync(fd) }
}

export function latestThreadForCwd(root: string, cwd: string, exclude?: ReadonlySet<string>): string | null {
  for (const file of allRollouts(root)) {
    const first = readFirstLine(file)
    if (!first) continue
    try {
      const o = JSON.parse(first)
      if (o?.type === 'session_meta' && o.payload?.cwd === cwd && !o.payload.source?.subagent) {
        const id = o.payload.id ?? null
        // Thread do vizinho: segue procurando, em vez de devolver o 1º achado.
        if (id && exclude?.has(id)) continue
        return id
      }
    } catch { /* ignora */ }
  }
  return null
}
