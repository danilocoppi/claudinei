import { usePane } from './pane'
import { progressKey, useStore } from './store'
import type { SessionInfo } from './types'

type Sessions = Pick<ReturnType<typeof useStore.getState>, 'activeLocalId' | 'sessions'>

// Na tela dividida, duas abas do mesmo motor só se distinguem pela sessão: quem está
// na segunda conversa passa o `localId` dela.
function current(s: Sessions, projectId: number, engine?: string, localId = s.activeLocalId) {
  const session = localId && s.sessions[localId]
  if (session && session.projectId === projectId && (!engine || session.engine === engine)) return session
}

// A padrão conserva as chaves antigas de cache. Na rede, inclusive ela
// precisa do endereço completo assim que surgir uma segunda aba.
export const extraId = (session?: SessionInfo) => session?.extraTab ? session.tabId : undefined

export function chatKey(projectId: number, engine: string, s = useStore.getState(), localId?: string) {
  return progressKey(projectId, engine, extraId(current(s, projectId, engine, localId)))
}

export function useChatKey(projectId: number, engine: string, localId?:string) {
  const pane = usePane()
  return useStore(s => localId && s.sessions[localId] ? progressKey(projectId,engine,extraId(s.sessions[localId])) : chatKey(projectId, engine, s, pane))
}

export function tabQuery(projectId: number, engine?: string, separator = '?', localId?: string) {
  const id = current(useStore.getState(), projectId, engine, localId)?.tabId
  return id ? separator + 'tabId=' + encodeURIComponent(id) : ''
}

// Capturar antes de enfileirar. Uma reconexão não pode redirecionar uma ação pendente.
export function sessionAddress(localId: string) {
  const s = useStore.getState().sessions[localId]
  if (!s?.tabId) return
  if (!s.generation || s.status === 'dead' || s.status === 'stopped') return { tabId: s.tabId }
  return { tabId: s.tabId, generation: s.generation, engineSessionId: s.engineSessionId ?? null }
}

export function historyParams(localId: string, query?: URLSearchParams) {
  const params = new URLSearchParams(query)
  const target = sessionAddress(localId)
  if (target) {
    params.set('tabId', target.tabId)
    if (target.generation && target.engineSessionId) {
      params.set('sessionGeneration', target.generation)
      if (!params.has('engineSessionId')) params.set('engineSessionId', target.engineSessionId)
    }
  }
  return params
}
