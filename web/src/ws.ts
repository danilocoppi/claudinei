import {newOperation} from './questionChannel'
import type { Delivery, DeliveryFailure, FieldSend } from './wsContext'
import { followsTab } from '../../shared/terminal-tabs'
import { sessionAddress } from './tabScope'

/** Mensagens enfileiradas durante a queda expiram após este prazo: entregar um
 *  `interrupt`/`send_message` clicado minutos atrás faria a ação errada na hora errada. */
const QUEUE_TTL_MS = 15_000
// Dez atualizações por segundo mantêm o texto fluido sem pintar a tela por token.
const STREAM_BATCH_MS = 100

export function connectWs(
  onMessage: (msg: any) => void,
  /** Chamado quando uma RE-conexão abre (não a primeira): eventos podem ter se
   *  perdido na queda — o app deve ressincronizar (invalidar históricos etc.). */
  onReconnect?: () => void,
) {
  // Só o socket remetente recebe a confirmação. Uma queda sem confirmação
  // registra a devolução, mas nunca dispara uma segunda entrega automática.
  const sent = new Map<string, Delivery>()
  // O recibo é definitivo para a conexão. Só uma recusa explícita daquela
  // operação, na mesma conexão, pode devolvê-la depois do recibo.
  const accepted = new Map<string, Delivery>()
  const settle = (msg: {operationId?:string}, failure?: DeliveryFailure) => {
    if (!msg.operationId) return
    const restore = sent.get(msg.operationId)
    if (!restore) return
    sent.delete(msg.operationId)
    if (failure) restore(failure)
    else restore.accepted?.()
  }
  let ws: WebSocket
  type Envelope = { operationId?:string; localId?:string; type?:string }
  let queue: { msg: Envelope; ts: number }[] = []
  let expiry: ReturnType<typeof setTimeout> | undefined
  // Uma única espera para a fila inteira, inclusive se a rede não voltar.
  const expire = () => {
    clearTimeout(expiry)
    expiry = undefined
    while (queue.length) {
      const left = queue[0].ts + QUEUE_TTL_MS - Date.now()
      if (left > 0) {
        expiry = setTimeout(expire, left)
        break
      }
      const { msg } = queue.shift()!
      if (msg.operationId) settle(msg, 'unsent')
      else if (msg.type !== 'mark_read') {
        deliver({ type:'error',localId:msg.localId,message:'A conexão caiu e o envio expirou. Reenvie a mensagem ou ação.' })
      }
    }
  }
  const disconnected = (closing:boolean) => {
    accepted.clear()
    const waiting = new Set(queue.map(q => q.msg.operationId))
    for (const operationId of sent.keys()) {
      if (!waiting.has(operationId)) settle({operationId}, 'uncertain')
      else if (closing) settle({operationId}, 'unsent')
    }
    if (closing) { clearTimeout(expiry); queue = [] }
  }
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let closed = false
  let everOpened = false
  const streams = new Map<string, any>()
  let streamTimer: ReturnType<typeof setTimeout> | undefined
  const deliver = (msg: any) => {
    try { onMessage(msg) } catch (err) { console.error('[ws] falha ao processar mensagem', err) }
  }
  const flushStreams = () => {
    clearTimeout(streamTimer); streamTimer = undefined
    for (const msg of streams.values()) deliver(msg)
    streams.clear()
  }

  const flushSession = (id: string) => {
    const pending = streams.get(id)
    if (!pending) return
    streams.delete(id)
    deliver(pending)
  }

  const transmit = (msg: Envelope) => {
    try {
      const wire=JSON.stringify(msg)
      // Acima do teto o servidor fecharia a conexão antes do recibo.
      if(msg.operationId && wire.length>2*1024*1024 && new TextEncoder().encode(wire).length>8*1024*1024){
        settle(msg,'unsent')
        deliver({type:'error',localId:msg.localId,message:'Mensagem grande demais. Envie o conteúdo como arquivo.',code:'message_too_long'})
        return
      }
      ws.send(wire)
      if (msg.operationId) sent.get(msg.operationId)?.transmitted?.()
    } catch (error) {
      if (!msg.operationId) throw error
      settle(msg, 'unsent')
    }
  }

  const open = () => {
    const scheme = location.protocol === 'https:' ? 'wss://' : 'ws://'
    ws = new WebSocket(`${scheme}${location.host}/ws`)
    const socket = ws
    ws.onmessage = (e) => {
      if (closed || socket !== ws) return
      try {
        const msg = JSON.parse(e.data)
        if (msg?.type === 'message_accepted') {
          const original = sent.get(msg.operationId)
          if (original && msg.watchModel) accepted.set(msg.operationId,original)
          settle(msg)
          return
        }
        if (msg?.type === 'model_result') {
          const original = accepted.get(msg.operationId)
          accepted.delete(msg.operationId)
          if (original && msg.refused) {
            original('unsent')
            window.dispatchEvent(new Event('claudinei:catalog-refused'))
          }
          return
        }
        if (msg?.type === 'error' && ['model_unavailable','engine_account_changed'].includes(msg.code))
          window.dispatchEvent(new Event('claudinei:catalog-refused'))
        if (msg?.type === 'error') settle(msg,msg.uncertain?'uncertain':'unsent')
        if (msg?.type === 'session_event' && msg.event?.kind === 'stream' && typeof msg.event.text === 'string') {
          // Only the parent's preview goes into the chat's shared stream buffer.
          if (msg.event.raw?.parent_tool_use_id || msg.event.raw?.agent_id) return
          const previous = streams.get(msg.localId)
          streams.set(msg.localId, previous && previous.generation === msg.generation ? { ...msg, event: { ...msg.event, text: previous.event.text + msg.event.text } } : msg)
          streamTimer ??= setTimeout(flushStreams, typeof document !== 'undefined' && document.hidden ? 250 : STREAM_BATCH_MS)
          if (streams.get(msg.localId).event.text.length >= 32_768) flushSession(msg.localId)
        } else {
          // Publica os deltas ANTES da resposta final/status que limpa o preview.
          if (!msg?.localId) flushStreams()
          else if (msg.type !== 'subagent_progress') flushSession(msg.localId)
          deliver(msg)
        }
      } catch (err) {
        console.error('[ws] falha ao processar mensagem', err)
      }
    }
    ws.onopen = () => {
      if (closed || socket !== ws) return
      if (everOpened) onReconnect?.()
      everOpened = true
      expire()
      clearTimeout(expiry)
      expiry = undefined
      for (const q of queue) transmit(q.msg)
      queue = []
    }
    ws.onclose = (event) => {
      if (closed || socket !== ws) return
      disconnected(false)
      if (event?.code === 1008 && event.reason === 'access_hours') {
        disconnected(true); streams.clear(); clearTimeout(streamTimer); closed = true
        window.dispatchEvent(new Event('claudinei:access-restricted'))
        return
      }
      if (event?.code === 1008) window.dispatchEvent(new Event('claudinei:check-access'))
      flushStreams()
      if (!closed) reconnectTimer = setTimeout(open, 2000)
    }
  }
  open()

  return {
    // Decisões só no socket aberto. Nenhuma permissão atravessa uma queda na fila.
    sendDecision(msg:{type:string;localId:string;[key:string]:unknown},restore:Delivery) {
      if (closed || ws.readyState!==WebSocket.OPEN) {restore('unsent');return}
      const operationId=newOperation()
      sent.set(operationId,restore)
      this.send({...msg,operationId})
    },
    sendText(msg: FieldSend, restore: Delivery) {
      if (closed) { restore('unsent'); return }
      const operationId = newOperation()
      sent.set(operationId,restore)
      this.send({...msg, operationId})
    },
    send(msg: object) {
      if (closed) return
      if ('localId' in msg && typeof msg.localId === 'string' && !('tabId' in msg)) {
        const address = sessionAddress(msg.localId)
        msg = { ...msg, ...('type' in msg && followsTab(msg) ? {tabId:address?.tabId} : address) }
      }
      if (ws.readyState === WebSocket.OPEN) transmit(msg)
      else {
        queue.push({ msg, ts: Date.now() })
        expiry ??= setTimeout(expire, QUEUE_TTL_MS)
      }
    },
    close() {
      closed = true
      disconnected(true)
      clearTimeout(streamTimer); streams.clear()
      if (reconnectTimer) clearTimeout(reconnectTimer)
      ws.close()
    },
  }
}
