import { StringDecoder } from 'node:string_decoder'
import type { ClaudeEvent } from './events.js'
import { eventTime, withTime } from '../engine/event-time.js'

/**
 * Tamanho do CONTEXTO da conversa (tokens) a partir do `usage` de UMA mensagem
 * `assistant`: novo + cache lido + cache criado é exatamente o que entrou
 * naquela requisição, isto é, a conversa inteira até ali. É o número que o
 * medidor da UI mostra e que o auto-compact compara com a janela.
 * Ausente/malformado → undefined (o medidor simplesmente não aparece).
 *
 * NÃO use o usage do `result`: ele SOMA todas as requisições do turno. Medido na
 * CLI 2.1.274, um turno com 5 chamadas Bash fecha com 182.557 ali, contra 34.449
 * de conversa real — 5,3x. Quanto mais ferramentas o turno usa, mais inflado; o
 * auto-compact que confiasse nisso dispararia com a janela quase vazia.
 */
function contextTokensOf(usage: unknown): number | undefined {
  if (!usage || typeof usage !== 'object') return undefined
  const u = usage as Record<string, unknown>
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  const total = n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens)
  return total > 0 ? total : undefined
}

export function classifyLine(line: string): ClaudeEvent | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  let obj: any
  try {
    obj = JSON.parse(trimmed)
  } catch {
    return { kind: 'parse_error', line: trimmed.slice(0,1024) }
  }
  if (obj === null || typeof obj !== 'object') return { kind: 'raw', raw: obj }
  switch (obj.type) {
    case 'system':
      if (obj.subtype === 'init') {
        return { kind: 'init', sessionId: obj.session_id, model: obj.model ?? '', slashCommands: Array.isArray(obj.slash_commands) ? obj.slash_commands : [], raw: obj }
      }
      return withTime({ kind: 'system', subtype: obj.subtype ?? 'unknown', raw: obj }, eventTime(obj))
    case 'assistant':
      return withTime({ kind: 'assistant', message: obj.message, raw: obj, contextTokens: contextTokensOf(obj.message?.usage) }, eventTime(obj))
    case 'user':
      return withTime({ kind: 'user', message: obj.message, raw: obj }, eventTime(obj))
    case 'result':
      return {
        kind: 'result',
        subtype: obj.subtype ?? 'unknown',
        isError: Boolean(obj.is_error),
        resultText: typeof obj.result === 'string' ? obj.result : '',
        costUsd: typeof obj.total_cost_usd === 'number' ? obj.total_cost_usd : 0,
        raw: obj,
      }
    case 'stream_event':
      if (obj.event?.type === 'content_block_delta' && obj.event.delta?.type === 'text_delta') {
        return { kind: 'stream', text: obj.event.delta.text ?? '', raw: obj }
      }
      return { kind: 'raw', raw: obj }
    default:
      return { kind: 'raw', raw: obj }
  }
}

export function createLineParser(onEvent: (e: ClaudeEvent) => void) {
  const decoder = new StringDecoder('utf8')
  const limit = 64 * 1024 * 1024
  let fragments: string[] = []
  let bytes = 0
  let skipping = false
  function read(text: string) {
    let start = 0
    while (start < text.length) {
      const end = text.indexOf('\n', start)
      if (!skipping) {
        const part = text.slice(start, end === -1 ? undefined : end)
        bytes += Buffer.byteLength(part)
        if (bytes > limit) {
          skipping = true
          fragments = []
          onEvent({ kind: 'parse_error', line: 'Claude: registro maior que 64 MiB' })
        } else fragments.push(part)
      }
      if (end === -1) return
      const event = skipping ? null : classifyLine(fragments.join(''))
      fragments = []
      skipping = false
      bytes = 0
      if (event) onEvent(event)
      start = end + 1
    }
  }
  const feed = (chunk: Buffer | string) => read(typeof chunk === 'string' ? chunk : decoder.write(chunk))
  return Object.assign(feed, { end: () => read(decoder.end() + '\n') })
}
