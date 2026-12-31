import { create } from 'zustand'
import { fetchHistoryWindow } from '../api'
import { useStore } from '../store'
import type { SearchHit } from '../types'
import { visitKey, visitModel, type VisitModel, type VisitPage } from './visitModel'

type Direction = 'before' | 'after'
type Notice = 'changed' | 'ambiguous' | 'missing'
export interface Visit {
  localId: string
  // Só as páginas contíguas entram no modelo. As demais são atalhos do Ctrl+F.
  pages: VisitPage[]
  cache: VisitPage[]
  model: VisitModel
  focus: { key: string; field: SearchHit['field']; align?: 'start' | 'end' }
}
interface State { visit: Visit | null; newMessages: number; notice: Notice | null; pending: 'around' | Direction | null }
const empty: State = { visit: null, newMessages: 0, notice: null, pending: null }
export const useVisit = create<State>(() => empty)
const get = useStore.getState
let request: AbortController | undefined

export function cancelVisitRequest() {
  request?.abort()
  request = undefined
  if (useVisit.getState().pending) useVisit.setState({ pending: null })
}
export function closeVisit() {
  if (!request && !useVisit.getState().visit && !useVisit.getState().notice) return
  cancelVisitRequest()
  useVisit.setState(empty)
}

export function conversationChanged(s: ReturnType<typeof get>, prev: ReturnType<typeof get>) {
  const id = prev.activeLocalId
  if (!id) return false
  const a = prev.sessions[id], b = s.sessions[id]
  return id !== s.activeLocalId || s.view !== prev.view || s.me?.id !== prev.me?.id || s.authStatus !== prev.authStatus
    || a?.generation !== b?.generation || a?.tabId !== b?.tabId
    || a?.engine !== b?.engine || a?.engineSessionId !== b?.engineSessionId || a?.projectId !== b?.projectId
    || (prev.historyCursor[id]?.conv !== undefined && s.historyCursor[id]?.conv !== prev.historyCursor[id]?.conv)
}

useStore.subscribe((s, prev) => {
  const { visit, notice } = useVisit.getState()
  if (!request && !visit && !notice) return
  if (conversationChanged(s, prev)) return closeVisit()
  if (!visit || s.chat === prev.chat) return
  // Só as mensagens acrescentadas ao fim. Uma página anterior em voo pode
  // chegar depois do salto, e um único evento pode trazer ações e texto.
  const id = visit.localId
  const before = prev.chat[id], after = s.chat[id]
  if (!after || after === before || after.length <= (before?.length ?? 0)) return
  if (before?.length && before.at(-1)?.key === after.at(-1)?.key) return
  let count = 0
  for (let i = before?.length ?? 0; i < after.length; i++) {
    const kind = after[i].kind
    if (kind === 'user_text' || kind === 'assistant_text' || kind === 'task_message'
      || kind === 'scheduled_message' || kind === 'claudinei_message') count++
  }
  if (count) useVisit.setState(state => ({ newMessages: state.newMessages + count }))
})

function begin(pending: NonNullable<State['pending']>) {
  cancelVisitRequest()
  request = new AbortController()
  useVisit.setState({ pending, notice: null })
  return request.signal
}
function warn(notice: Notice) {
  cancelVisitRequest()
  useVisit.setState({ notice, ...(notice === 'changed' && { visit: null }) })
  return null
}

function publish(localId: string, pages: VisitPage[], model: VisitModel, focus: Visit['focus'], pos: number) {
  const old = useVisit.getState().visit
  const first = pages[0]
  const last = pages[pages.length - 1]
  const cache = [...(old?.pages ?? []), ...(old?.cache ?? [])].filter(p =>
    p.generation === first.generation && p.engineSessionId === first.engineSessionId && !pages.includes(p)
    && ((p.next ?? Infinity) <= (first.previous ?? 0) || (p.previous ?? 0) >= (last.next ?? Infinity)))
    .sort((a, b) => Math.abs((a.target?.pos ?? a.previous ?? 0) - pos) - Math.abs((b.target?.pos ?? b.previous ?? 0) - pos))
    .slice(0, 3 - pages.length)
  useVisit.setState({ visit: { localId, pages, cache, model, focus }, ...(!old && { newMessages: 0 }), pending: null, notice: null })
  request = undefined
  return focus.key
}

function show(localId: string, pages: VisitPage[], hit: SearchHit, model = visitModel(pages)) {
  const key = visitKey(model, hit)
  if (!key) return undefined
  if (key === 'ambiguous') return warn('ambiguous')
  return publish(localId, pages, model, { key, field: hit.field }, hit.pos)
}

// false = compatibilidade com servidores antigos. undefined = pedido cancelado.
export async function visitHit(localId: string, hit: SearchHit): Promise<string | null | false | undefined> {
  if (get().activeLocalId !== localId) return
  cancelVisitRequest()
  const session = get().sessions[localId]
  const id = session?.engineSessionId ?? hit.engineSessionId
  if (!id || !session) return false
  if (hit.engineSessionId && hit.engineSessionId !== id) return warn('changed')
  const previous = useVisit.getState().visit
  if (previous && (!hit.generation || hit.generation === previous.pages[0].generation)) {
    const found = show(localId, previous.pages, hit, previous.model)
    if (found !== undefined) return found
    for (const p of previous.cache) {
      if (hit.pos < (p.previous ?? 0) || hit.pos >= (p.next ?? Infinity)) continue
      const key = show(localId, [p], hit)
      if (key !== undefined) return key
    }
  }
  const signal = begin('around')
  const params = new URLSearchParams({ engineSessionId: id, engine: session.engine, pos: String(hit.pos), field: hit.field })
  if (hit.unit) params.set('unit', hit.unit)
  if (hit.toolUseId) params.set('toolUseId', hit.toolUseId)
  if (hit.generation) {
    params.set('generation', hit.generation)
    if (hit.eventIndex !== undefined && hit.blockIndex !== undefined) {
      params.set('eventIndex', String(hit.eventIndex))
      params.set('blockIndex', String(hit.blockIndex))
    }
  }
  try {
    let page = await fetchHistoryWindow(localId, params, signal)
    if (signal.aborted) return
    const retry = page.status === 'stale'
    if (retry) {
      for (const key of ['generation', 'eventIndex', 'blockIndex']) params.delete(key)
      page = await fetchHistoryWindow(localId, params, signal)
      if (signal.aborted) return
    }
    if (page.status === 'ok') {
      if (page.engineSessionId !== id) return warn('changed')
      const target = page.target ? { ...hit, ...page.target } : hit
      const key = show(localId, [page], target)
      return key === undefined ? warn('missing') : key
    }
    if (page.status === 'ambiguous') return warn('ambiguous')
    if (page.status === 'stale') return warn('changed')
    if (['no_reader', 'fork_pending', 'read_failed'].includes(page.reason)) return false
    return warn(retry ? 'changed' : 'missing')
  } catch (err) {
    if (signal.aborted) return
    const status = (err as { status?: number }).status
    return !status || status === 404 || status >= 500 ? false : warn('missing')
  } finally {
    if (request?.signal === signal) cancelVisitRequest()
  }
}

export async function extendVisit(direction: Direction) {
  const v = useVisit.getState().visit
  if (!v) return
  const back = direction === 'before'
  const edge = back ? v.pages[0] : v.pages[v.pages.length - 1]
  const pos = back ? edge.previous : edge.next
  if (pos === null) return
  const signal = begin(direction)
  const { generation, engineSessionId } = edge
  try {
    const params = new URLSearchParams({ engineSessionId, generation, direction, pos: String(pos) })
    const page = await fetchHistoryWindow(v.localId, params, signal)
    if (signal.aborted) return
    if (page.status === 'stale') return warn('changed')
    if (page.status !== 'ok') return warn('missing')
    if (page.generation !== generation || page.engineSessionId !== engineSessionId) return warn('changed')
    if (back ? (page.previous !== null && page.previous >= pos) : (page.next !== null && page.next <= pos)) return warn('missing')
    const pages = back ? [page, ...v.pages].slice(0, 3) : [...v.pages, page].slice(-3)
    const model = visitModel(pages)
    // A página de trás abre na última mensagem nova, a da frente na primeira.
    const added = model.rows.filter(row => back ? row.pos < pos : row.pos >= pos)
    const row = back ? added.at(-1) : added[0]
    const key = row?.key ?? (back ? model.rows[0] : model.rows.at(-1))?.key ?? 'edge'
    publish(v.localId, pages, model, { key, field: 'text', align: back ? 'end' : 'start' }, pos)
  } catch {
    if (!signal.aborted) warn('missing')
  } finally {
    if (request?.signal === signal) cancelVisitRequest()
  }
}
