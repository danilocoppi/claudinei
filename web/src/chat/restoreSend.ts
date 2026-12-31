import { create } from 'zustand'
import { useStore } from '../store'
import { isSlashCommand } from '../slash'
import { validSpoken, type Draft } from '../speech/dictation'
import type { RefChip } from './refChips'
import type { DeliveryFailure } from '../wsContext'

const prefix = 'claudinei:returned:'
let sequence = 0

interface Returned {
  id: string
  owner: number
  localId: string
  sentAt: number
  order: number
  kind: 'command' | 'message'
  draft: Draft
  refs: RefChip[]
  reason: DeliveryFailure
  pending?: string
  volatile?: boolean
}

export const isCommand = (text: string) => text.startsWith('!') || isSlashCommand(text)

function valid(item: Returned, key: string) {
  return item && prefix + item.id === key && typeof item.id === 'string' &&
    (item.pending === undefined || typeof item.pending === 'string') &&
    Number.isSafeInteger(item.owner) && typeof item.localId === 'string' &&
    Number.isFinite(item.sentAt) && Number.isSafeInteger(item.order) &&
    (item.reason === 'unsent' || item.reason === 'uncertain') &&
    typeof item.draft?.text === 'string' && (item.draft.spoken === undefined || validSpoken(item.draft.text,item.draft.spoken)) &&
    Array.isArray(item.refs) && item.refs.every(r => typeof r?.id === 'string' && typeof r.text === 'string')
}

// Uma chave por envio. Nenhuma escrita de uma janela substitui a lista de outra.
export const useReturns = create<Returned[]>(() => [])
const bySend = (a: Returned, b: Returned) => a.sentAt - b.sentAt || a.order - b.order || a.id.localeCompare(b.id)

// Uma trava exclusiva por documento. As outras janelas só adquirem a trava
// depois do fechamento ou F5 e então conferem se ainda há pendências no disco.
const windowId = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
const lockName = (id: string) => 'claudinei:sender:' + id
const watching = new Set<string>()
// Pedir a trava ao iniciar o documento, antes de haver campo para enviar.
// Se a primeira gravação vier junto com o pedido de trava, o evento storage
// da outra janela pode chegar antes de o navegador concedê-la ao remetente.
if (navigator.locks) {
  const lifetime = new Promise<void>(resolve => {
    window.addEventListener('pagehide', event => { if (!event.persisted) resolve() })
  })
  void navigator.locks.request(lockName(windowId), () => lifetime)
}

function markWindow() {
  // HTTP sem Web Locks: um marcador por página, retirado ao sair.
  if (navigator.locks) return
  try { localStorage.setItem(lockName(windowId), '1') } catch { return }
  window.addEventListener('pagehide', clearWindow, { once: true })
}

function clearWindow(event: PageTransitionEvent) {
  if (event.persisted) {
    window.addEventListener('pagehide', clearWindow, { once: true })
    return
  }
  try { localStorage.removeItem(lockName(windowId)) } catch { /* acesso indisponível */ }
}

function watchSender(id: string) {
  if (id === windowId || watching.has(id)) return
  if (!navigator.locks) return
  watching.add(id)
  void navigator.locks.request(lockName(id), () => {
    watching.delete(id)
    reload(id)
  })
}

function persist(item: Returned) {
  try {
    localStorage.setItem(prefix + item.id, JSON.stringify(item))
    return true
  } catch { return false }
}

// O recibo pode ter chegado enquanto esperávamos a trava. Conferir no disco
// sem recriar o que foi removido nem assumir a fase vista na primeira leitura.
function reload(released?: string) {
  const pending = new Set<string>()
  const rows = useReturns.getState().filter(r => r.volatile)
  const volatile = new Set(rows.map(r => r.id))
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(prefix)) continue
      try {
        const item = JSON.parse(localStorage.getItem(key) ?? 'null')
        if (!valid(item,key) || volatile.has(item.id)) continue
        if (item.pending) {
          if (item.pending === windowId) continue
          if (navigator.locks && item.pending !== released) { pending.add(item.pending); continue }
          if (!navigator.locks && localStorage.getItem(lockName(item.pending))) continue
          delete item.pending
          if (!persist(item)) item.volatile = true
        }
        rows.push(item)
      } catch { /* Um item corrompido não esconde os demais. */ }
    }
  } catch { return }
  useReturns.setState(rows.sort(bySend), true)
  for (const id of pending) watchSender(id)
}

export function watchReturns() {
  const changed = (e: StorageEvent) => { if (e.key === null || e.key.startsWith(prefix) || e.key.startsWith(lockName(''))) reload() }
  window.addEventListener('storage', changed)
  reload()
  return () => window.removeEventListener('storage', changed)
}

export function removeReturn(item: Returned) {
  try { localStorage.removeItem(prefix + item.id) } catch { if (!item.volatile) return false }
  useReturns.setState(rows => rows.filter(r => r.id !== item.id), true)
  return true
}

// Fixar a identidade antes de entregar ao socket. Na recusa talvez já estejamos
// na tela de login ou com outra conta e outro terminal abertos.
export function trackSend(localId: string, key: string | undefined, draft: Draft, refs: RefChip[]) {
  const owner = useStore.getState().me?.id
  const sentAt = Date.now()
  const order = ++sequence
  const id = [sentAt, order, ...crypto.getRandomValues(new Uint32Array(3))].join('-')
  const item: Returned | undefined = owner == null ? undefined : {
    id, localId, owner, sentAt, order, draft, refs, pending: windowId, reason: 'unsent',
    kind: isCommand(draft.text) ? 'command' : 'message',
  }
  if (item) {
    markWindow()
    persist(item)
  }
  const fail = (reason: DeliveryFailure) => {
    if (!item) return
    delete item.pending
    item.reason = reason
    if (!persist(item)) item.volatile = true
    useReturns.setState(rows => [...rows, item].sort(bySend), true)
    if (reason === 'unsent' && key) {
      useStore.setState(s => {
        if ((s.me?.id ?? s.suspendedUser) !== owner || !s.chat[localId]) return s
        return { chat: { ...s.chat, [localId]: s.chat[localId].filter(row => row.key !== key) } }
      })
    }
  }
  return Object.assign(fail, {
    transmitted() {
      if (!item) return
      item.reason = 'uncertain'
      persist(item)
    },
    accepted() {
      if (!item) return
      try { localStorage.removeItem(prefix + id) } catch { /* acesso indisponível */ }
    },
  })
}

// Controles que também enviam texto usam o mesmo recibo e a mesma
// recuperação manual do campo. Os clientes antigos só têm send.
export function sendTracked(ws:React.ContextType<typeof import('../wsContext').WsContext>,localId:string,text:string,key?:string){
  const message={type:'send_message' as const,localId,text}
  if(ws?.sendText) ws.sendText(message,trackSend(localId,key,{text},[]))
  else ws?.send(message)
}
