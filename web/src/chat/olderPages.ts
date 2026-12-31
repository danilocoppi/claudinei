import {sameAccess} from '../sameAccess'
import { useCallback, useSyncExternalStore } from 'react'
import { useStore } from '../store'
import { fetchHistory } from '../api'
import { currentRows } from './rows'
import { prependedNodes } from './nodes'

/**
 * Página anterior da conversa: o carregador ÚNICO, de quem chega ao topo da
 * lista (ChatView) e de quem vai a uma ocorrência antiga da busca. Um pedido
 * por vez por sessão: quem pede com um no ar recebe o mesmo. Dois caminhos
 * independentes pediriam o mesmo `before` em paralelo, e o `prependHistory`
 * descartaria a segunda página como velha.
 */

/** Tamanho da página que sobe. */
export const OLDER_PAGE_LIMIT = 200

export interface OlderResult {
  /** A página chegou (falha: false — o cursor ficou onde estava). */
  ok: boolean
  /**
   * Entrou e o topo não ganhou nó novo — página sem nada que apareça, ou só
   * ações que entraram no grupo do topo: o cursor andou, mas a lista não vê
   * nada novo no topo e não avisa de novo.
   */
  topUnchanged: boolean
}

const inFlight = new Map<string, Promise<OlderResult>>()
/**
 * Sessões que esperam o operador para pedir a página anterior: o último pedido
 * falhou, ou a sequência automática do topo bateu no teto. O topo da lista
 * mostra "carregar mensagens anteriores" (sem isso, nem "carregando" nem
 * "início": o operador não saberia que há mais acima). Uma página que entra,
 * venha de quem vier, tira a espera.
 */
const waitingTop = new Set<string>()
const listeners = new Set<() => void>()
const notify = () => { for (const l of listeners) l() }

// Um pedido da execução anterior não ocupa o lugar do novo, nem pode
// aplicar uma página com o mesmo cursor depois de uma reconexão.
useStore.subscribe((s,prev) => {
  if (s.sessions === prev.sessions && sameAccess(s.me,prev.me) && s.authStatus === prev.authStatus) return
  for (const id of new Set([...inFlight.keys(),...waitingTop])) {
    if (s.me?.id === prev.me?.id && s.authStatus === prev.authStatus &&
      s.sessions[id]?.generation === prev.sessions[id]?.generation &&
      s.sessions[id]?.engineSessionId === prev.sessions[id]?.engineSessionId) continue
    inFlight.delete(id)
    waitingTop.delete(id)
    notify()
  }
})

/** Põe a sessão à espera do operador no topo (falha ou teto da sequência). */
export function markOlderWaiting(localId: string): void {
  if (waitingTop.has(localId)) return
  waitingTop.add(localId)
  notify()
}

/** A sessão espera o operador para pedir a página anterior? */
export function isOlderWaiting(localId: string): boolean {
  return waitingTop.has(localId)
}

/** Há uma página anterior a caminho para a sessão? */
export function isLoadingOlder(localId: string): boolean {
  return inFlight.has(localId)
}

/**
 * Pede a página anterior ao cursor da sessão e a acrescenta no topo, com o
 * `before` pedido (o prependHistory descarta a página se o cursor andou
 * enquanto ela vinha). Null quando não há o que pedir (sem cursor, ou já no
 * começo). Falha não marca o começo: devolve `ok: false`.
 */
export function loadOlderPage(localId: string): Promise<OlderResult> | null {
  const emCurso = inFlight.get(localId)
  if (emCurso) return emCurso
  const cursor = useStore.getState().historyCursor[localId]
  if (!cursor || cursor.atStart) return null
  const before = cursor.before
  const p = fetchHistory(localId, before, OLDER_PAGE_LIMIT)
    .then((page): OlderResult => {
      if (inFlight.get(localId) !== p) return {ok:false,topUnchanged:false}
      const st0 = useStore.getState()
      const antes = currentRows(st0, localId)
      st0.prependHistory(localId, page, before)
      waitingTop.delete(localId)
      const st = useStore.getState()
      const topUnchanged = !page.atStart && page.before < before && st.historyCursor[localId]?.before === page.before
        && prependedNodes(antes, currentRows(st, localId)) === 0
      return { ok: true, topUnchanged }
    })
    .catch((err): OlderResult => {
      console.error('[chat] falha ao carregar mensagens anteriores', err)
      return { ok: false, topUnchanged: false }
    })
    .finally(() => {
      if (inFlight.get(localId) !== p) return
      inFlight.delete(localId)
      notify()
    })
  inFlight.set(localId, p)
  notify()
  return p
}

/** O topo da lista mostra "carregando…" com a página a caminho, venha de quem vier. */
export function useLoadingOlder(localId: string | undefined): boolean {
  const subscribe = useCallback((cb: () => void) => {
    listeners.add(cb)
    return () => { listeners.delete(cb) }
  }, [])
  return useSyncExternalStore(subscribe, () => (localId ? inFlight.has(localId) : false))
}

/** O topo da lista convida a carregar a página anterior: falhou, ou a sequência automática parou no teto. */
export function useOlderWaiting(localId: string | undefined): boolean {
  const subscribe = useCallback((cb: () => void) => {
    listeners.add(cb)
    return () => { listeners.delete(cb) }
  }, [])
  return useSyncExternalStore(subscribe, () => (localId ? waitingTop.has(localId) : false))
}
