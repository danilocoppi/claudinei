import { useLayoutEffect, useMemo, useReducer, useRef, useState, type RefObject } from 'react'
import { useStore } from '../store'
import type { ChatItem, SessionInfo } from '../types'
import { foldId } from './folds'
import { buildChatRows, memberKey, type ChatRow } from './rows'
import { nextTurnStarted, tailClosed } from './roles'
import { readingTurn as primary, parallelReading } from './listHandle'
import { anchor, anchorTarget, settleScroll } from './scrollTarget'
import { isAtBottom } from '../scrollFollow'

function selectionIn(el: HTMLElement) {
  const selection = document.getSelection()
  return !!selection && !selection.isCollapsed && selection.rangeCount > 0 && selection.getRangeAt(0).intersectsNode(el)
}

/** Só a conversa em tela pode adiar o fechamento. A chave de um membro
 * acompanha a confirmação no mesmo set das dobras. */
export function useChatRows(items: ChatItem[], session: SessionInfo | undefined, following: boolean,
  scroller: RefObject<HTMLElement | null>, list?: typeof import('./listHandle').chatListRef) {
  const readingTurn = list ? parallelReading : primary
  const enabled = useStore(s => s.appearance.collapseSteps)
  const id = session?.localId
  const folds = useStore(s => enabled && id ? s.folds[id] : undefined)
  const pending = !!session?.pendingQuestion || !!session?.pendingPermissions?.length
  const closed = useMemo(() => !!session && enabled && tailClosed(session, items),
    [items, enabled, session?.status, session?.turnEndedAt, session?.backgroundOnly, pending])
  const previous = useRef<{ id?: string; conv?: string | null; closed: boolean;
    items: ChatItem[]; enabled: boolean; rows: ChatRow[] }>()
  const last = previous.current
  const same = last && id === last.id && session?.engineSessionId === last.conv
  const el = scroller.current
  // A altura transitória da lista entre o evento e a rolagem automática
  // não é sinal de leitura. Decidir só ao fechar, pelo estado de acompanhamento.
  const held = same && enabled ? readingTurn.current : undefined
  const closing = same && enabled && last.enabled && !last.closed && last.items.length > 0 &&
    (closed || nextTurnStarted(last.items, items))
  const selected = !!((held || closing) && el && selectionIn(el))
  let reading = held
  if (following && !selected) reading = undefined
  else if (!held && closing && id) {
    reading = { localId: id, key: last.items.at(-1)?.key }
  }
  // Só escuta enquanto há uma seleção a preservar. A releitura do fim
  // troca as chaves ao vivo e desmontaria os nós do Range selecionado.
  const [, checkSelection] = useReducer(n => n + 1, 0)
  useLayoutEffect(() => {
    if (!selected || !el) return
    const check = () => { if (!selectionIn(el)) checkSelection() }
    document.addEventListener('selectionchange', check)
    return () => document.removeEventListener('selectionchange', check)
  }, [selected, el])
  // A sessão troca até em atualizações de contexto e de atividade dos filhos.
  // Para a classificação só interessam os identificadores das decisões.
  const permissions = JSON.stringify(session?.pendingPermissions?.map(p => p.toolUseId))
  const rows = useMemo(() => buildChatRows(items, session, folds, enabled, reading, closed),
    [items, id, session?.engine, session?.engineSessionId, session?.status, closed,
      session?.pendingQuestion?.toolUseId, permissions, folds, enabled, reading])

  // Fixar a abertura herdada mesmo que o cabeçalho esteja fora da tela.
  // Fechar só o cartão do membro não deve esconder a sequência inteira.
  useLayoutEffect(() => {
    if (!folds || !id) return
    let next: Record<string, true> | undefined
    for (const row of rows) {
      if (row.kind !== 'steps' || !row.open) continue
      if (row.items.some(m => folds[foldId(memberKey(m), 'steps')])) continue
      next ??= { ...folds }
      next[foldId(memberKey(row.items[0]), 'steps')] = true
    }
    if (next) useStore.setState(s => s.folds[id] === folds ? { folds: { ...s.folds, [id]: next } } : s)
  }, [id, rows, folds])

  // Ao sumir o indicador, o rodapé encolhe e a resposta desce. Conservar
  // o espaço que já estava à vista até o próximo turno, sem manter a animação.
  const [reserved, reserve] = useState(0)
  let space = same && enabled && closed ? reserved : 0
  let oldHeight = 0
  if (closing && closed && el && (reading || rows.length < last.rows.length) &&
      items.at(-1)?.kind === 'assistant_text' && last.items.at(-1)?.key === items.at(-1)?.key) {
    const footer = el.querySelector('.chat-scroll__inner--bottom')
    if (footer?.querySelector('.typing')) {
      oldHeight = el.clientHeight
      // Se a conversa já cabia inteira, preservar também o espaço livre.
      const gap = el.getBoundingClientRect().bottom - footer.parentElement!.getBoundingClientRect().bottom
      space = footer.getBoundingClientRect().height + Math.max(0, gap)
    }
  }
  const saved = same && el && enabled !== last.enabled
    ? following && isAtBottom(el) ? 'end' : anchor(el)
    : undefined
  useLayoutEffect(() => {
    // No celular, o campo de envio também muda de altura ao acabar.
    const height = oldHeight && el ? space + Math.max(0, el.clientHeight - oldHeight) : space
    if (height !== reserved) reserve(height)
    previous.current = { id, conv: session?.engineSessionId, closed, items, enabled, rows }
    readingTurn.current = reading
    return () => { readingTurn.current = undefined }
  })
  useLayoutEffect(() => {
    if (!saved || !el) return
    const target = saved === 'end' ? { index: 'LAST', align: 'end' } as const : anchorTarget(rows, saved)
    if (target) return settleScroll(el, target, undefined, list)
  }, [id, enabled])
  return { rows, space, selected }
}
