import type { AgentEvent, Engine } from '../engine/types.js'
import type { ContentBlock } from '../claude/events.js'
import { readPage } from '../history-page.js'
import { cortar, deSubagente, saidaDaFerramenta, textoDoOperador, umaLinha } from '../branch/handoff.js'

/**
 * O pacote do turno em andamento: o que a cópia escondida precisa saber do
 * turno que o corte deixou de fora (a mensagem que o abriu, as ferramentas já
 * registradas e o último texto). Vai ao agente, então fica em inglês.
 */

/** Teto do pacote inteiro, em caracteres. */
export const PACKET_MAX_CHARS = 20_000
/** Caracteres do resultado de cada ferramenta. */
export const PACKET_TOOL_RESULT_MAX = 400
/** Caracteres do resumo do input de cada ferramenta. */
const TOOL_INPUT_MAX = 200
/** Caracteres do nome da ferramenta (um nome de MCP pode ser longo). */
const TOOL_NAME_MAX = 100
/**
 * A abertura e o último texto nunca saem, mas cada um é cortado neste teto:
 * os dois juntos, com o cabeçalho, cabem sempre no `PACKET_MAX_CHARS`.
 */
const KEEP_MAX = 8_000
/** Eventos por página lida do histórico, e quantas páginas no máximo. */
const PAGE_ITEMS = 200
const MAX_PAGES = 20

const HEAD = '=== the turn in progress (not finished yet) ==='

interface ToolCall { name: string; input: unknown; result: string | null }

/** Os blocos de um evento (conteúdo string vira um bloco de texto). */
function blocosDe(evt: AgentEvent & { kind: 'assistant' | 'user' }): ContentBlock[] {
  const c = evt.message?.content
  if (typeof c === 'string') return c ? [{ type: 'text', text: c }] : []
  return Array.isArray(c) ? c : []
}

/** O resumo do input em uma linha: o primeiro campo conhecido, senão o JSON. */
function resumoDoInput(input: unknown): string {
  const obj = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const campo = ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description']
    .map((k) => obj[k])
    .find((v): v is string => typeof v === 'string' && v.trim() !== '')
  let json = ''
  try { json = JSON.stringify(input ?? {}) ?? '' } catch { /* input circular: fica sem resumo */ }
  return cortar(umaLinha(campo ?? json), TOOL_INPUT_MAX)
}

function linhaDaFerramenta(t: ToolCall): string {
  const nome = cortar(umaLinha(t.name) || 'tool', TOOL_NAME_MAX)
  const resumo = resumoDoInput(t.input)
  const saida = t.result === null ? '(no result yet)' : cortar(umaLinha(t.result), PACKET_TOOL_RESULT_MAX) || '(empty)'
  return `Tool: ${nome}${resumo ? ` ${resumo}` : ''} → ${saida}`
}

/**
 * Monta o pacote a partir dos eventos do turno (mais antigo → mais recente).
 * Sem a abertura, sem ferramentas e sem texto do assistente, `null`.
 *
 * - A abertura é o primeiro texto do operador (o mesmo critério do pacote de
 *   contexto: sem o que a CLI injetou nem os subagentes).
 * - Cada `tool_use` casa com o `tool_result` pelo id; sem resultado ainda, a
 *   linha diz `(no result yet)`.
 * - Acima de `PACKET_MAX_CHARS`, saem as linhas de ferramenta mais antigas, e
 *   uma linha diz quantas saíram.
 */
export function buildTurnPacket(events: AgentEvent[]): string | null {
  let abertura: string | null = null
  let ultimoTexto: string | null = null
  const tools: ToolCall[] = []
  const porId = new Map<string, ToolCall>()
  for (const evt of events) {
    if ((evt.kind !== 'assistant' && evt.kind !== 'user') || deSubagente(evt)) continue
    if (evt.kind === 'assistant') {
      for (const b of blocosDe(evt)) {
        if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) ultimoTexto = b.text
        else if (b?.type === 'tool_use') {
          const t: ToolCall = { name: typeof b.name === 'string' ? b.name : '', input: b.input, result: null }
          tools.push(t)
          if (typeof b.id === 'string' && b.id) porId.set(b.id, t)
        }
      }
      continue
    }
    for (const b of blocosDe(evt)) {
      if (b?.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue
      const t = porId.get(b.tool_use_id)
      if (t) t.result = saidaDaFerramenta(b.content)
    }
    if (abertura === null) {
      const texto = textoDoOperador(evt)
      if (texto) abertura = texto
    }
  }
  if (abertura === null && ultimoTexto === null && tools.length === 0) return null

  const topo = [HEAD, `Started with: ${abertura === null ? '(not recorded)' : cortar(abertura, KEEP_MAX)}`]
  const fim = `Last text from the assistant: ${ultimoTexto === null ? '(none yet)' : cortar(ultimoTexto, KEEP_MAX)}`
  const linhas = tools.map(linhaDaFerramenta)
  const tamanho = (xs: string[]) => xs.reduce((n, l) => n + l.length + 1, 0)
  const fixo = tamanho(topo) + fim.length
  let total = fixo + tamanho(linhas)
  if (total <= PACKET_MAX_CHARS) return [...topo, ...linhas, fim].join('\n')
  // Tira das mais antigas até caber, contando a linha que avisa quantas saíram.
  let saiu = 0
  const aviso = (n: number) => `(${n} older tool calls left out)`
  while (saiu < linhas.length && total + aviso(saiu + 1).length + 1 > PACKET_MAX_CHARS) {
    total -= linhas[saiu].length + 1
    saiu++
  }
  return [...topo, ...(saiu ? [aviso(saiu)] : []), ...linhas.slice(saiu), fim].join('\n')
}

/** A hora do evento em ms, tirada do `raw` da linha do motor; undefined quando não tem. */
function horaDe(evt: AgentEvent): number | undefined {
  const raw = ('raw' in evt ? evt.raw : undefined) as Record<string, any> | undefined
  if (!raw || typeof raw !== 'object') return undefined
  // Claude e Codex: `timestamp` ISO na linha. OpenCode: `time.start` (ms) na parte.
  const cands: unknown[] = [raw.timestamp, raw.time?.start, raw.time?.created, raw.state?.time?.start]
  for (const c of cands) {
    if (typeof c === 'string') { const ms = Date.parse(c); if (Number.isFinite(ms)) return ms }
    if (typeof c === 'number' && Number.isFinite(c)) return c < 1e12 ? c * 1000 : c
  }
  return undefined
}

/**
 * Os eventos do turno em andamento. Com hora nos eventos, tudo o que vem depois
 * do último evento com hora anterior a `turnStartedAt` (o mesmo critério do
 * corte, branch/cut.ts). Os sem hora entre os dois turnos entram no novo: no
 * OpenCode o `raw` é a parte, e a parte de texto do operador pode vir sem hora
 * enquanto as do assistente e das ferramentas têm. Sem hora em nenhum evento,
 * do último texto do operador em diante (o inverso do `dropOpenTurn`).
 */
function doTurno(events: AgentEvent[], turnStartedAt: number): AgentEvent[] {
  let temHora = false
  for (let i = events.length - 1; i >= 0; i--) {
    const h = horaDe(events[i])
    if (h === undefined) continue
    temHora = true
    if (h < turnStartedAt) return events.slice(i + 1)
  }
  if (temHora) return events
  for (let i = events.length - 1; i >= 0; i--) if (textoDoOperador(events[i])) return events.slice(i)
  return events
}

/** A leitura já chegou antes do início do turno (ou, sem hora, à mensagem que o abriu)? */
function alcancou(events: AgentEvent[], turnStartedAt: number): boolean {
  let temHora = false
  for (const e of events) {
    const h = horaDe(e)
    if (h === undefined) continue
    temHora = true
    if (h < turnStartedAt) return true
  }
  return !temHora && events.some((e) => textoDoOperador(e) !== '')
}

/**
 * O pacote lido do histórico do motor: páginas de trás para a frente até
 * passar do início do turno (ou o começo da conversa), e o pacote do que é do
 * turno. `null` quando o turno ainda não escreveu nada.
 */
export async function readTurnPacket(engine: Engine, projectPath: string, engineSessionId: string,
  turnStartedAt: number): Promise<string | null> {
  let events: AgentEvent[] = []
  let before: number | undefined
  for (let pagina = 0; pagina < MAX_PAGES; pagina++) {
    const page = await readPage(engine, projectPath, engineSessionId, { minItems: PAGE_ITEMS, ...(before !== undefined ? { before } : {}) })
    events = [...page.events, ...events]
    if (page.atStart || alcancou(page.events, turnStartedAt)) break
    // A janela não andou para trás: parar em vez de ler a mesma página de novo.
    if (before !== undefined && page.start >= before) break
    before = page.start
  }
  return buildTurnPacket(doTurno(events, turnStartedAt))
}
