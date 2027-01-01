// O screencast da aba (CDP `Page.startScreencast`): JPEG qualidade 55, até o tamanho
// do viewport. Cada quadro vai ao `onFrame` a até 10 quadros/s; o ack ao Chromium, que libera
// o próximo quadro, sai no mínimo `minAckMs` (100 ms) depois do anterior: no
// máximo 10 quadros por segundo, e nenhum com a página parada.
//
// start/stop/restart podem chegar em rajada (espectadores entrando e saindo): os
// pedidos ao CDP vão um de cada vez, e cada um confere o estado desejado na hora
// de rodar (`running()` diz o desejado).

export interface CdpLike {
  send(method: string, params?: object): Promise<any>
  on(ev: string, fn: (p: any) => void): void
  off(ev: string, fn: (p: any) => void): void
}

export interface Screencast {
  start(): Promise<void>
  stop(): Promise<void>
  /** Para e começa de novo, com o tamanho atual (ou na sessão CDP nova). Parado: nada. */
  restart(): Promise<void>
  refreshScale?(): void
  running(): boolean
}

const QUALITY = 55
const MIN_ACK_MS = 100
const FRAME_EVENT = 'Page.screencastFrame'

export function createScreencast(o: {
  cdp: CdpLike
  size: () => { width: number; height: number }
  onFrame: (jpeg: Buffer, size: { width: number; height: number }) => void
  scale?: (size: {width:number; height:number}) => number
  blocked?: () => boolean
  minAckMs?: number /* 100 */
  now?: () => number
}): Screencast {
  const minAckMs = o.minAckMs ?? MIN_ACK_MS
  const now = o.now ?? Date.now
  /** O desejado (o que `running()` responde). */
  let want = false
  /** O screencast pedido ao Chromium e ainda não parado. */
  let active = false
  /** Muda a cada start/stop: quadro e ack de uma rodada velha não valem. */
  let gen = 0
  /** O tamanho com que a rodada atual começou (vai com cada quadro). */
  let started = { width: 0, height: 0 }
  let scale = 1
  let handler: ((p: any) => void) | null = null
  let latest: string | undefined
  let lastFrame = -Infinity
  let framesSent = 0
  let flush: ReturnType<typeof setTimeout> | undefined
  let lastAck = -Infinity
  const ackTimers = new Set<ReturnType<typeof setTimeout>>()
  let chain: Promise<void> = Promise.resolve()

  function onCdpFrame(g: number, p: any): void {
    if (g !== gen || !active) return
    const sessionId = p?.sessionId
    // Em rajada, envie só o quadro mais recente ao vencer o intervalo.
    // Cada quadro continua recebendo seu próprio ack.
    const t = now()
    // Confira antes de guardar o JPEG. A proteção pode acabar antes do envio agendado.
    if (typeof p?.data === 'string' && !o.blocked?.()) {
      latest = p.data
      const deliver = () => {
        flush = undefined
        if (g !== gen || !active || latest === undefined) return
        const data = latest
        latest = undefined
        lastFrame = now()
        framesSent++
        try { o.onFrame(Buffer.from(data, 'base64'), { ...started }) } catch { /* o ack sai mesmo assim */ }
      }
      if (!flush) {
        const wait = framesSent < 2 ? 0 : Math.min(minAckMs, lastFrame + minAckMs - t)
        if (wait <= 0) deliver()
        else flush = setTimeout(deliver, wait)
      }
    }
    const at = Math.min(t + minAckMs, Math.max(t, lastAck + minAckMs))
    lastAck = at
    const send = () => {
      if (g !== gen || !active) return
      void o.cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => { /* página fechada ou trocada */ })
    }
    if (at <= t) { send(); return }
    const timer = setTimeout(() => { ackTimers.delete(timer); send() }, at - t)
    ackTimers.add(timer)
  }

  async function doStart(): Promise<void> {
    if (active || !want) return
    const g = ++gen
    lastAck = lastFrame = -Infinity
    framesSent = 0
    started = { ...o.size() }
    scale = o.scale?.(started) ?? 1
    handler = (p) => onCdpFrame(g, p)
    o.cdp.on(FRAME_EVENT, handler)
    active = true
    try {
      await o.cdp.send('Page.startScreencast', {
        format: 'jpeg', quality: QUALITY, maxWidth: Math.ceil(started.width * scale), maxHeight: Math.ceil(started.height * scale), everyNthFrame: 1,
      })
    } catch {
      // Sessão fechada ou página travada: fica parado por dentro; o próximo
      // start/restart (página recriada, viewport novo) tenta de novo.
      if (g === gen) unbind()
    }
  }

  /** Desliga a rodada atual sem falar com o Chromium. */
  function unbind(): void {
    active = false
    gen++
    if (handler) { o.cdp.off(FRAME_EVENT, handler); handler = null }
    for (const t of ackTimers) clearTimeout(t)
    latest = undefined
    ackTimers.clear()
    clearTimeout(flush)
    flush = undefined
  }

  async function doStop(): Promise<void> {
    if (!active) return
    unbind()
    await o.cdp.send('Page.stopScreencast').catch(() => { /* sessão já fechada */ })
  }

  /** Enfileira um pedido; a fila não para numa falha. */
  function enqueue(op: () => Promise<void>): Promise<void> {
    chain = chain.then(op).catch(() => {})
    return chain
  }

  return {
    start() {
      want = true
      return enqueue(doStart)
    },
    stop() {
      want = false
      return enqueue(doStop)
    },
    restart() {
      return enqueue(async () => {
        if (!want) return
        await doStop()
        await doStart()
      })
    },
    refreshScale() {
      if (active && want && o.scale && scale !== o.scale(started)) void this.restart()
    },
    running: () => want,
  }
}
