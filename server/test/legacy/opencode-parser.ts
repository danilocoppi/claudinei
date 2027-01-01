import type { AgentEvent } from '../../src/engine/types.js'
import type { ApiMessage, ContentBlock } from '../../src/claude/events.js'

const assistant = (content: ContentBlock[], raw: unknown): AgentEvent =>
  ({ kind: 'assistant', message: { role: 'assistant', content } as ApiMessage, raw })
const user = (content: ContentBlock[], raw: unknown): AgentEvent =>
  ({ kind: 'user', message: { role: 'user', content } as ApiMessage, raw })

/** Um evento (linha) do `opencode run --format json` → 0..2 AgentEvents de chat. */
export function classifyOpenCodeLine(line: string): AgentEvent[] {
  const s = line.trim()
  if (!s) return []
  let o: any
  try { o = JSON.parse(s) } catch { return [{ kind: 'parse_error', line: s }] }
  switch (o.type) {
    case 'text':
      return typeof o.part?.text === 'string' ? [assistant([{ type: 'text', text: o.part.text }], o)] : []
    case 'reasoning':
      return o.part?.text ? [assistant([{ type: 'thinking', thinking: String(o.part.text) }], o)] : []
    case 'tool_use': {
      const p = o.part ?? {}
      const st = p.state ?? {}
      return [
        assistant([{ type: 'tool_use', id: p.callID, name: p.tool, input: st.input ?? {} }], o),
        user([{ type: 'tool_result', tool_use_id: p.callID, content: st.output ?? '', is_error: (st.metadata?.exit ?? 0) !== 0 || st.status === 'error' }], o),
      ]
    }
    case 'step_start':
    case 'step_finish':
    case 'error':
      return []  // tratados pelo turn parser (tokens/sessionId/erro), não viram chat
    default:
      return [{ kind: 'raw', raw: o }]
  }
}

interface Tokens { input: number; cachedInput: number; output: number; reasoning: number; total: number }

/**
 * Stateful por turno: emite init (1º sessionID) + eventos de chat; acumula texto/tokens/erro; finish() = o result do turno.
 * `skipSessionId` (turno de cópia `--fork -s <origem>`): esse id nunca vira o init; vale o próximo id diferente.
 * `onStepStart`: o agente abriu um passo. A CLI só conta uma ferramenta quando ela termina; é o único aviso antes disso.
 */
export function createOpenCodeTurnParser(onEvent: (e: AgentEvent) => void, model?: string, opts: { skipSessionId?: string; onStepStart?: () => void } = {}) {
  let buf = ''
  let sessionId: string | undefined
  let lastText = ''
  let tokens: Tokens | undefined
  let costUsd=0, write=0
  let errorMsg: string | undefined

  const handleLine = (line: string): void => {
    const s = line.trim()
    if (!s) return
    let o: any
    try { o = JSON.parse(s) } catch { onEvent({ kind: 'parse_error', line: s }); return }
    // 1º sessionID → init
    if (!sessionId && typeof o.sessionID === 'string' && o.sessionID !== opts.skipSessionId) {
      const sid: string = o.sessionID
      sessionId = sid
      onEvent({ kind: 'init', sessionId: sid, model: model ?? '', slashCommands: [], raw: o })
    }
    if (o.type === 'step_start') opts.onStepStart?.()
    // step_finish carrega os tokens em part.tokens (não no topo do evento).
    const stepTokens = o.type === 'step_finish' ? (o.part?.tokens ?? o.tokens) : undefined
    if (stepTokens) {
      // A soma no step_finish inclui o raciocínio à parte e os dois caches.
      const n=(v:number)=>Number.isSafeInteger(v)&&v>=0?v:0
      tokens??={input:0,cachedInput:0,output:0,reasoning:0,total:0}
      tokens.input+=n(stepTokens.input)
      tokens.cachedInput+=n(stepTokens.cache?.read)
      tokens.output+=n(stepTokens.output)
      tokens.reasoning+=n(stepTokens.reasoning)
      write+=n(stepTokens.cache?.write)
      tokens.total+=n(stepTokens.total)||n(stepTokens.input)+n(stepTokens.output)+n(stepTokens.reasoning)+n(stepTokens.cache?.read)+n(stepTokens.cache?.write)
      if(Number.isFinite(o.part?.cost)&&o.part.cost>0)costUsd+=o.part.cost
    }
    if (o.type === 'error') { errorMsg = o.error?.data?.message ?? o.error?.message ?? 'opencode error' }
    if (o.type === 'text' && typeof o.part?.text === 'string') lastText = o.part.text
    for (const e of classifyOpenCodeLine(line)) onEvent(e)
  }

  return {
    feed(chunk: Buffer | string): void {
      buf += chunk.toString()
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) handleLine(line)
    },
    /** Chamado no close do processo (fim do turno). */
    finish(): AgentEvent {
      if (buf.trim()) { handleLine(buf); buf = '' }
      const reported = costUsd>0 ? {reported:{value:costUsd,source:'engine' as const,unit:'USD'}} : {}
      return errorMsg
        ? { kind: 'result', subtype: 'error', isError: true, resultText: errorMsg, costUsd, ...reported, inputExcludesRead:true,extraSpent:write+(tokens?.reasoning??0), tokens, raw: {} }
        : { kind: 'result', subtype: 'success', isError: false, resultText: lastText, costUsd, ...reported, inputExcludesRead:true,extraSpent:write+(tokens?.reasoning??0), tokens, raw: {} }
    },
  }
}
