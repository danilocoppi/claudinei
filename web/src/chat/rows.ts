import type { ChatItem, SessionInfo } from '../types'
import type { useStore } from '../store'
import { groupActions, type ChatNode } from './grouping'
import { classifyChat, tailClosed } from './roles'
import { isTime } from './times'
import { foldId } from './folds'
import { readingTurn, parallelReading } from './listHandle'

export interface StepRow {
  kind: 'steps'
  items: { item: ChatItem; index: number }[]
  start: number
  open: boolean
  duration?: number
}
export type ChatRow = ChatNode | StepRow
export const memberFolds = ['steps', 'group', 'tool', 'thinking'] as const
export const memberKey = ({ item, index }: StepRow['items'][number]) => item.key ?? 'i' + index

/** Uma única projeção para a lista, os saltos e o avanço do cursor.
 * Primeiro respeita as linhas de ações existentes. Só junta duas ou mais
 * dessas linhas e nunca esconde uma intervenção dentro de ações vizinhas. */
export function buildChatRows(items: ChatItem[], session: SessionInfo | undefined,
  folds: Record<string, true> | undefined, enabled: boolean, reading?: typeof readingTurn.current,
  closed = !!session && enabled && tailClosed(session, items)): ChatRow[] {
  const working = session?.status === 'working'
  if (!enabled || !session || !items.length) return groupActions(items, working)
  const classified = classifyChat(items, session, closed)
  const end = classified[classified.length - 1].turn
  let limit = closed ? items.length : Math.max(0, end)
  if (reading?.localId === session.localId) {
    const index = reading.key ? items.findIndex(it => it.key === reading.key) : -1
    // Sem referência, só o último turno já encerrado espera.
    const turn = classified[index]?.turn ?? classified[limit - 1]?.turn
    if (turn !== undefined) limit = Math.min(limit, Math.max(0, turn))
  }
  const base = groupActions(items, (!closed && working) || (!!reading && limit < items.length),
    i => i >= limit || classified[i].role === 'step')
  if (limit === 0) return base

  const rows: ChatRow[] = []
  const first = (node: ChatNode) => node.kind === 'item' ? node.index : node.start
  for (let n = 0; n < base.length;) {
    const start = first(base[n])
    const { role, turn } = classified[start]
    if (start >= limit || role !== 'step') {
      rows.push(base[n++])
      continue
    }
    let next = n + 1
    while (next < base.length) {
      const other = classified[first(base[next])]
      if (other.role !== 'step' || other.turn !== turn) break
      next++
    }
    if (next === n + 1) {
      rows.push(base[n++])
      continue
    }
    const stop = next < base.length ? first(base[next]) : items.length
    const members = classified.slice(start, stop)
    const open = !!folds && members.some(m => memberFolds.some(name => folds[foldId(memberKey(m), name)]))
    const from = items[start].at
    const to = items[classified[stop]?.turn === turn ? stop : stop - 1].at
    const ms = isTime(from) && isTime(to) ? to - from : 0
    rows.push({ kind: 'steps', start, items: members, open, ...(ms >= 1000 && { duration: ms }) })
    if (open) for (let i = start; i < stop; i++) rows.push({ kind: 'item', item: items[i], index: i })
    n = next
  }
  return rows
}

export function currentRows(s: ReturnType<typeof useStore.getState>, id: string) {
  return buildChatRows(s.chat[id] ?? [], s.sessions[id], s.folds[id], s.appearance.collapseSteps, s.beside === id ? parallelReading.current : readingTurn.current)
}
