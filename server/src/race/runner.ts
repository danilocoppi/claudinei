import type { RaceAnswer, RaceLane } from '../../../shared/race.js'
import type { EngineSession, AgentEvent } from '../engine/types.js'
import { measuredUsage } from '../delegate/usage.js'
import type { EngineUsageService } from '../engine-usage.js'

const tail = (text: string) => (text.length <= 32000 ? text : '…' + text.slice(-31999))

// Apenas texto público da conversa e nomes das ferramentas. Não persistir o
// protocolo bruto, raciocínio, saídas de shell ou entradas dos pedidos de permissão.
export async function runLane(
  session: EngineSession,
  lane: RaceLane,
  prompt: string,
  signal: AbortSignal,
  record?: EngineUsageService['record'],
  observe?: (info: unknown) => void,
  answers: RaceAnswer[] = [],
) {
  let done = false
  let grace: ReturnType<typeof setTimeout> | undefined
  let streamed = ''
  let liveText = ''
  let last = ''
  let result = false
  let partial = false
  let finish!: (error?: Error) => void
  const ended = new Promise<void>((resolve, reject) => {
    finish = (error) => {
      if (done) return
      done = true
      if (error) reject(error)
      else resolve()
    }
  })
  const cancel = () => finish()
  const settle = () => {
    clearTimeout(grace)
    if (
      !result ||
      session.pendingQuestion ||
      session.pendingPermissions?.length ||
      session.backgroundTasks?.some((t) => !t.ambient) ||
      session.status === 'working'
    )
      return
    // O Claude pode abrir outro turno ao receber a conclusão de um subagente.
    grace = setTimeout(() => finish(), 350)
  }
  const status = () => {
    if (done) return
    if (session.status === 'dead' || session.status === 'stopped') {
      finish(result ? undefined : new Error(session.lastStderr || 'Sessão encerrada sem resultado.'))
      return
    }
    lane.question = session.pendingQuestion
    const permission = session.pendingPermissions?.[0]
    lane.permission = permission && {
      requestId: permission.requestId,
      tool: permission.toolName,
      detail: JSON.stringify(permission.input, null, 2),
    }
    lane.status = lane.question || lane.permission || session.backgroundOnly ? 'waiting' : 'running'
    if (session.status === 'working' && !session.backgroundOnly) result = false
    settle()
  }
  const event = (e: AgentEvent) => {
    if (done || e.kind === 'parse_error' || (e.raw as { parent_tool_use_id?: string } | null)?.parent_tool_use_id)
      return
    if (lane.engine === 'claude' && e.kind === 'raw') {
      const raw = e.raw as { type?: string; rate_limit_info?: unknown } | null
      if (raw?.type === 'rate_limit_event') {
        try {
          observe?.(raw.rate_limit_info)
        } catch {
          /* A métrica é opcional. */
        }
      }
    }
    if (e.kind === 'init') {
      if (e.model) lane.actualModel = e.model
      if (e.sessionId) lane.sessionId = e.sessionId
    }
    if (e.kind === 'stream') {
      streamed += e.text
      partial = true
      liveText = tail(liveText + e.text)
      lane.text = liveText
    }
    if (e.kind === 'assistant') {
      const content = e.message.content
      const text =
        typeof content === 'string'
          ? content
          : content
              .filter((b) => b.type === 'text')
              .map((b) => b.text)
              .join('\n')
      if (text) {
        last = text
        partial = true
        lane.text = tail(last)
        streamed = liveText = ''
        lane.tool = undefined
      }
      if (Array.isArray(content))
        for (const block of content)
          if (block.type === 'tool_use') {
            const turn = lane.turns?.at(-1)
            if (turn) turn.tools++
            if (turn?.mode !== 'test') lane.tools++
            lane.tool = block.name
          }
    }
    if (e.kind !== 'result') return
    const measured = measuredUsage(e)
    const tokens = measured?.tokens
    const turn = lane.turns?.at(-1)
    for (const target of turn ? (turn.mode === 'test' ? [turn] : [lane, turn]) : [lane]) {
      target.results = (target.results ?? 0) + 1
      if (tokens != null) target.tokens = (target.tokens ?? 0) + tokens
      if (e.costUsd > 0 && Number.isFinite(e.costUsd)) {
        target.costUsd = (target.costUsd ?? 0) + e.costUsd
        target.priced = (target.priced ?? 0) + 1
      } else target.partialCost = true // o adaptador também usa 0 para preço ausente
    }
    if (e.tokens && record) {
      try {
        record(lane.engine, e.tokens)
      } catch (err) {
        console.warn('[race] uso', err)
      }
    }
    const text = e.resultText || streamed || last
    const usage = e.tokens
    answers.push({
      at: Date.now(),
      text,
      tokens,
      costUsd: e.costUsd || undefined,
      input: usage?.input ?? (measured && measured.input + (measured.cache ?? 0)),
      output: measured?.output,
      cached: measured?.cache,
      reasoning: usage?.reasoning,
    })
    partial = false
    streamed = liveText = last = ''
    if (e.isError || e.subtype === 'interrupted')
      return finish(new Error(e.resultText || session.lastStderr || 'O agente interrompeu o turno.'))
    lane.text = tail(text || lane.text)
    lane.tool = undefined
    result = true
    // Vários motores mudam o status logo depois de emitir result.
    settle()
  }
  session.on('status', status)
  session.on('event', event)
  signal.addEventListener('abort', cancel)
  try {
    session.start()
    if (!done && !signal.aborted) session.send(prompt)
    if (signal.aborted) cancel()
    await ended
  } finally {
    if (partial) answers.push({ at: Date.now(), text: streamed || last })
    done = true
    clearTimeout(grace)
    signal.removeEventListener('abort', cancel)
    session.off('event', event)
    session.off('status', status)
    delete lane.question
    delete lane.permission
    delete lane.tool
    lane.status = 'finishing'
    if (signal.aborted || !result) await session.interrupt().catch(() => {})
    if (session.sessionId) lane.sessionId = session.sessionId
    await session.stop()
  }
}
