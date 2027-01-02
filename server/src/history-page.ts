import { chatMedia } from './chat-media.js'
import { indexGeneration } from './history-generation.js'
import type { AgentEvent, Engine } from './engine/types.js'

/**
 * Histórico em páginas. `pos` é o byte de início da linha do evento no arquivo
 * da engine: estável porque o arquivo só cresce no fim, e é por ele que a tela
 * identifica cada mensagem e pede "a página antes do byte X". Vários eventos
 * podem dividir o mesmo `pos` quando saem da mesma linha.
 */
export type PositionedEvent = AgentEvent & { pos: number }

export interface HistoryPage {
  indexGeneration?: string
  events: PositionedEvent[]
  /** Byte da primeira linha lida: a próxima página pede `before = start`. */
  start: number
  /** Chegou ao começo da conversa: não há página anterior. */
  atStart: boolean
}

export interface HistoryPageOptions {
  signal?:AbortSignal
  /** Só eventos de linhas que começam antes deste byte. Ausente = até o fim. */
  before?: number
  /** Quantos eventos bastam para parar de crescer a janela. */
  minItems: number
  maxBytes?: number
  firstChunkBytes?: number
  withGeneration?: boolean
}

/**
 * Uma página do histórico de qualquer engine. Quem não lê por posição (OpenCode,
 * que monta o histórico do próprio banco) devolve o trecho que o `readHistory`
 * já entrega, numerado pelo índice e sempre no começo.
 */
export async function readPage(engine: Engine, projectPath: string, id: string, opts: HistoryPageOptions): Promise<HistoryPage> {
  if (engine.readHistoryPage) return engine.readHistoryPage(projectPath, id, opts)
  const all = await engine.readHistory(projectPath, id, opts.signal)
  const events = all.map((e, i): PositionedEvent => ({ ...e, pos: i }))
  return {
    ...(opts.withGeneration && { indexGeneration: indexGeneration(JSON.stringify([projectPath, id]), all) }),
    events: opts.before === undefined ? events : events.filter((e) => e.pos < opts.before!),
    start: 0,
    atStart: true,
  }
}

/** O que a rota de histórico devolve: os eventos e por onde pedir a página anterior. */
export interface HistoryResponse {
  events: PositionedEvent[]
  /** A página anterior pede `before` igual a isto. */
  before: number
  atStart: boolean
}

/**
 * Os últimos `limit` eventos da página, sem partir uma linha: se o corte cai no
 * meio dos eventos de uma mesma linha (mesmo `pos`), a linha entra inteira e a
 * página sai um pouco acima do limite. Partir faria o resto da linha sumir de
 * vez — a página anterior pede só o que começa ANTES daquele byte.
 *
 * `before` é o `pos` do primeiro evento devolvido; página vazia devolve o
 * começo da janela lida, para quem pagina não voltar ao mesmo ponto.
 */
export function lastEventsOf(page: HistoryPage, limit: number): HistoryResponse {
  const { events } = page
  if (!events.length) return { events: [], before: page.start, atStart: page.atStart }
  let start=events.length, size=0
  const groups:PositionedEvent[][]=[]
  while(start>0 && events.length-start<limit){
    let i=start-1
    while(i>0 && events[i-1].pos===events[i].pos)i--
    const group=chatMedia(events.slice(i,start),true)
    size+=Buffer.byteLength(JSON.stringify(group))
    if(groups.length && size>1000000)break
    groups.push(group)
    start=i
  }
  return {events:groups.reverse().flat(),before:events[start].pos,atStart:start===0&&page.atStart}
}
