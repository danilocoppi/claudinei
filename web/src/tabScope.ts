import { progressKey, useStore } from './store'
import type { SessionInfo } from './types'

type Sessions = Pick<ReturnType<typeof useStore.getState>, 'activeLocalId' | 'sessions'>

function current(s: Sessions, projectId: number, engine?: string) {
  const session = s.activeLocalId && s.sessions[s.activeLocalId]
  if (session && session.projectId === projectId && (!engine || session.engine === engine)) return session
}

// A padrão conserva as chaves antigas de cache. Na rede, inclusive ela
// precisa do endereço completo assim que surgir uma segunda aba.
export const extraId = (session?: SessionInfo) => session?.extraTab ? session.tabId : undefined

export function chatKey(projectId: number, engine: string, s = useStore.getState()) {
  return progressKey(projectId, engine, extraId(current(s, projectId, engine)))
}

export function useChatKey(projectId: number, engine: string, localId?:string) {
  return useStore(s => localId && s.sessions[localId] ? progressKey(projectId,engine,extraId(s.sessions[localId])) : chatKey(projectId, engine, s))
}

export function tabQuery(projectId: number, engine?: string, separator = '?') {
  const id = current(useStore.getState(), projectId, engine)?.tabId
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
