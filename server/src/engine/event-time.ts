import type { AgentEvent } from './types.js'

/**
 * A hora de cada evento da conversa (`at`, epoch em ms). Só este módulo conhece
 * onde cada motor a guarda; a tela e o pacote do turno leem o `at` pronto.
 */

/** O maior valor que o `Date` aceita; acima dele, formatar a hora na tela é um erro. */
const MAX_MS = 8.64e15

/** Um valor de data em ms: ISO, ms ou segundos (número pequeno demais para ser ms). Ilegível ou impossível → undefined. */
function toMs(v: unknown): number | undefined {
  const ms = Math.round(typeof v === 'string' ? Date.parse(v) : typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : NaN)
  return ms > 0 && ms <= MAX_MS ? ms : undefined
}

/**
 * A hora gravada na linha (ou parte, ou mensagem) do motor; undefined quando não tem.
 * - Claude e Codex: `timestamp` ISO na linha;
 * - Kimi: `time` numérico na linha;
 * - OpenCode: `time.start` na parte de texto, `time.created` na mensagem e
 *   `state.time.start` na parte de ferramenta.
 */
export function eventTime(raw: unknown): number | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const o = raw as Record<string, any>
  for (const v of [o.timestamp, o.time, o.time?.start, o.time?.created, o.state?.time?.start]) {
    const ms = toMs(v)
    if (ms !== undefined) return ms
  }
  return undefined
}

/**
 * O evento com a hora `at`. Devolve o MESMO objeto se ele já tem hora, se `at`
 * falta ou se o tipo não vira item do chat (`stream`, `result`…): o campo só
 * existe quando há o que dizer.
 */
export function withTime<E extends AgentEvent>(event: E, at?: number): E {
  if (at === undefined) return event
  if (event.kind !== 'assistant' && event.kind !== 'user' && event.kind !== 'system') return event
  return event.at === undefined ? { ...event, at } : event
}
