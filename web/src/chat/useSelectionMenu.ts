import { extraId } from '../tabScope'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { progressKey, useStore } from '../store'
import { indexEntryText, rangeInEntryText } from '../marks/anchor'
import type { OperatorMark } from '../types'
import { keyPos } from './reconcile'
import { readChatSelection, type ChatSelection } from './selection'

/** O menu aberto: onde ele nasce (coordenadas da janela) e o trecho lido ao abrir. */
export interface SelectionMenuState { x: number; y: number; selection: ChatSelection }

/** Um retângulo em coordenadas da janela. */
export interface ScreenRect { left: number; right: number; top: number; bottom: number }

/** A barrinha de toque aberta: onde a seleção está na tela e o trecho lido quando ela assentou. */
export interface SelectionBarState { rect: ScreenRect; selection: ChatSelection }

/** Quanto tempo a seleção precisa ficar parada para a barrinha aparecer. */
const BAR_SETTLE_MS = 300

const COARSE_POINTER = '(pointer: coarse)'

/** O ContextMenu e o Shift+F10 abrem o menu do sistema logo depois da tecla: este é o prazo para engoli-lo. */
const KEY_MENU_WINDOW_MS = 1000

const isMenuKey = (e: KeyboardEvent) => e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)

/**
 * Onde fica o fim da seleção na tela, para o menu aberto pelo teclado nascer
 * junto dela. Sem retângulo medível (fim num ponto sem caixa, ou ambiente sem
 * layout), usa o canto da área da conversa.
 */
function selectionEndPoint(sel: Selection, root: HTMLElement): { x: number; y: number } {
  const range = sel.getRangeAt(sel.rangeCount - 1)
  const end = range.cloneRange()
  end.collapse(false)
  for (const r of [end, range]) {
    const rects = typeof r.getClientRects === 'function' ? r.getClientRects() : null
    const rect = rects && rects.length ? rects[rects.length - 1] : null
    if (rect && (rect.width || rect.height)) return { x: rect.right, y: rect.bottom }
  }
  const box = root.getBoundingClientRect()
  return { x: box.left + 16, y: box.top + 16 }
}

/** O dedo é o ponteiro principal (celular, tablet); acompanha a troca (um mouse ligado ao tablet). */
function useCoarsePointer(): boolean {
  const query = () => (typeof window !== 'undefined' ? window.matchMedia?.(COARSE_POINTER) : undefined)
  const [coarse, setCoarse] = useState(() => !!query()?.matches)
  useEffect(() => {
    const mq = query()
    if (!mq?.addEventListener) return
    const onChange = () => setCoarse(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return coarse
}

/**
 * Onde a seleção está na tela: a união das faixas. Sem retângulo medível
 * (ambiente sem layout), a caixa do elemento onde a seleção termina.
 */
function selectionRect(sel: Selection): ScreenRect {
  let box: ScreenRect | null = null
  for (let i = 0; i < sel.rangeCount; i++) {
    const range = sel.getRangeAt(i)
    const r = typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null
    if (!r || (!r.width && !r.height)) continue
    box = box
      ? { left: Math.min(box.left, r.left), right: Math.max(box.right, r.right), top: Math.min(box.top, r.top), bottom: Math.max(box.bottom, r.bottom) }
      : { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
  }
  if (box) return box
  const node = sel.focusNode
  const el = node?.nodeType === Node.ELEMENT_NODE ? (node as Element) : node?.parentElement
  const r = el?.getBoundingClientRect()
  return r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : { left: 0, right: 0, top: 0, bottom: 0 }
}

/**
 * As marcas de trecho da conversa do terminal `localId` que podem estar na
 * entrada de chave `key`: as da posição dela e as ainda sem posição (nascidas
 * numa mensagem ao vivo). Lidas do store na hora, sem assinar nada.
 */
function entryMarks(root: HTMLElement, localId: string, key: string | undefined): OperatorMark[] {
  const s = useStore.getState()
  const session = s.sessions[localId]
  if (!key || !session?.engineSessionId) return []
  const marks = s.marks[progressKey(session.projectId, session.engine, extraId(session))]
  if (!marks?.length) return []
  const live = !root.closest('.history-visit')
  const pos = keyPos(key)
  return marks.filter((m) => m.origin === 'message' && m.engineSessionId === session.engineSessionId
    && (m.pos === pos || (live && m.pos === null)))
}

function entryByKey(root: HTMLElement, key: string): HTMLElement | null {
  for (const entry of root.querySelectorAll<HTMLElement>('.chat-entry[data-key]')) {
    if (entry.dataset.key === key) return entry
  }
  return null
}

/**
 * O trecho com a marca que o contém, se houver uma. Os dois lados são achados
 * pela mesma âncora (marks/anchor.ts), que ignora espaço em branco: o espaço
 * que o triplo clique pega nas pontas não tira o trecho de dentro da marca.
 */
function withMark(root: HTMLElement, selection: ChatSelection, localId: string): ChatSelection {
  if (!selection.single) return selection
  const key = selection.entryKeys[0]
  const marks = entryMarks(root, localId, key)
  const entry = marks.length > 0 ? entryByKey(root, key) : null
  if (!entry) return selection
  const text = indexEntryText(entry)
  const sel = rangeInEntryText(text, selection.text, selection.prefix, selection.suffix)
  if (!sel) return selection
  const mark = marks.find((m) => {
    const r = rangeInEntryText(text, m.quote, m.prefix, m.suffix)
    return !!r && r.compareBoundaryPoints(Range.START_TO_START, sel) <= 0
      && r.compareBoundaryPoints(Range.END_TO_END, sel) >= 0
  })
  return mark ? { ...selection, markId: mark.id } : selection
}

/**
 * O clique direito sem seleção caiu sobre um trecho marcado: o ponto (x, y)
 * contra os retângulos de cada marca da entrada clicada. Devolve o trecho da
 * marca como se estivesse selecionado, ou `null`. Só roda no `contextmenu`.
 */
function markAtPoint(root: HTMLElement, target: Node, x: number, y: number, localId: string): ChatSelection | null {
  const el = target.nodeType === Node.ELEMENT_NODE ? (target as Element) : target.parentElement
  const entry = el?.closest<HTMLElement>('.chat-entry[data-key]')
  const key = entry?.dataset.key
  if (!entry || !key || !root.contains(entry)) return null
  const marks = entryMarks(root, localId, key)
  if (marks.length === 0) return null
  const text = indexEntryText(entry)
  for (const m of marks) {
    const r = rangeInEntryText(text, m.quote, m.prefix, m.suffix)
    if (!r || typeof r.getClientRects !== 'function') continue
    for (const b of r.getClientRects()) {
      if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) {
        return { text: m.quote, entryKeys: [key], single: true, prefix: m.prefix, suffix: m.suffix, markId: m.id }
      }
    }
  }
  return null
}

/**
 * O menu do clique direito sobre um trecho selecionado na conversa de
 * `scrollerRef`, e a barrinha que faz as vezes dele no toque. Para o menu, só
 * o `contextmenu` (e a tecla de menu) lê a seleção: com mouse, nada escuta
 * `selectionchange`, para não pôr trabalho em cada arrasto.
 *
 * Sem seleção no texto de uma mensagem, o clique direito segue nativo (sem
 * `preventDefault`), a não ser que caia sobre um trecho marcado pelo operador:
 * aí abre o menu daquela marca. Seleção dentro de uma marca leva a marca junto
 * (`ChatSelection.markId`), para o menu oferecer as ações dela. Os ouvintes ficam no documento e conferem a rolagem na
 * hora do evento: a lista virtual troca o elemento da rolagem ao trocar de
 * terminal, e um ouvinte preso ao elemento antigo ficaria surdo.
 *
 * Fecha ao trocar de terminal (`localId`) e quando o operador rola a conversa
 * (roda do mouse ou toque); o Esc, o clique fora e o acionar de uma ação são
 * do próprio `SelectionMenu`. A rolagem que a conversa faz sozinha (seguir o
 * fim enquanto o agente escreve) não fecha: o menu age sobre o trecho lido ao
 * abrir, não sobre a posição dele na tela.
 *
 * A barrinha (`bar`) existe só com ponteiro grosso (`pointer: coarse`): só aí
 * há ouvinte de `selectionchange`, e ele apenas reinicia a espera. Quando a
 * seleção fica parada por `BAR_SETTLE_MS`, ela é lida uma vez e, se cair no
 * texto de uma mensagem, a barrinha aparece junto dela. Seleção desfeita some
 * no mesmo prazo: o toque num botão da barrinha pode desfazer a seleção antes
 * do clique, e a ação usa o trecho lido ao assentar. Rolar a conversa (pelo
 * operador ou seguindo o agente) esconde a barrinha, que volta, no lugar novo
 * da seleção, quando a rolagem para. Abrir o menu (o "Mais") fecha a
 * barrinha, e ela não volta enquanto o menu estiver aberto.
 */
export function useSelectionMenu(scrollerRef: RefObject<HTMLElement | null>, localId: string): {
  menu: SelectionMenuState | null
  open(s: SelectionMenuState): void
  close(): void
  bar: SelectionBarState | null
  closeBar(): void
} {
  const [menu, setMenu] = useState<SelectionMenuState | null>(null)
  const [bar, setBar] = useState<SelectionBarState | null>(null)
  /**
   * O trecho da barrinha de pé, ou escondida só pela rolagem; `null` quando a
   * seleção mudou desde a leitura ou a barrinha foi fechada.
   */
  const barSelection = useRef<ChatSelection | null>(null)
  const menuOpen = useRef(false)
  menuOpen.current = menu !== null
  /** O terminal na hora do evento: os ouvintes do documento não renascem a cada troca. */
  const terminal = useRef(localId)
  terminal.current = localId
  const coarse = useCoarsePointer()

  const closeBar = useCallback(() => { barSelection.current = null; setBar(null) }, [])
  const open = useCallback((s: SelectionMenuState) => { closeBar(); setMenu(s) }, [closeBar])
  const close = useCallback(() => setMenu(null), [])

  useEffect(() => { setMenu(null); closeBar() }, [localId, scrollerRef, closeBar])

  useEffect(() => {
    /** Quando a tecla de menu abriu o nosso: o menu do sistema que vem atrás dela é engolido uma vez. */
    let keyOpenedAt = -Infinity

    const onContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return
      // O botão direito do mouse (2) nunca é o eco da tecla: esse vem sem botão.
      if (e.button !== 2 && performance.now() - keyOpenedAt < KEY_MENU_WINDOW_MS) {
        keyOpenedAt = -Infinity
        e.preventDefault()
        return
      }
      const root = scrollerRef.current
      if (!root || !(e.target instanceof Node) || !root.contains(e.target)) return
      const sel = window.getSelection()
      const read = readChatSelection(root, sel)
      if (!read && sel && !sel.isCollapsed && root.closest('.history-visit')) return
      const selection = read
        ? withMark(root, read, terminal.current)
        : markAtPoint(root, e.target, e.clientX, e.clientY, terminal.current)
      if (!selection) return
      e.preventDefault()
      setMenu({ x: e.clientX, y: e.clientY, selection })
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (!isMenuKey(e) || e.defaultPrevented) return
      const root = scrollerRef.current
      const sel = window.getSelection()
      if (!root || !sel) return
      const selection = readChatSelection(root, sel)
      if (!selection) return
      e.preventDefault()
      keyOpenedAt = performance.now()
      setMenu({ ...selectionEndPoint(sel, root), selection: withMark(root, selection, terminal.current) })
    }

    document.addEventListener('contextmenu', onContextMenu)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('contextmenu', onContextMenu)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [scrollerRef])

  // Rolagem pelo operador fecha. Só com o menu aberto: fora dele, nenhum custo por rolagem.
  const isOpen = menu !== null
  useEffect(() => {
    const el = scrollerRef.current
    if (!isOpen || !el) return
    const fechar = () => setMenu(null)
    const opts = { passive: true } as const
    el.addEventListener('wheel', fechar, opts)
    el.addEventListener('touchmove', fechar, opts)
    return () => {
      el.removeEventListener('wheel', fechar)
      el.removeEventListener('touchmove', fechar)
    }
  }, [isOpen, scrollerRef])

  useEffect(() => {
    if (!coarse) return
    let timer: ReturnType<typeof setTimeout> | undefined

    const settle = () => {
      timer = undefined
      const root = scrollerRef.current
      const sel = window.getSelection()
      if (!root || !sel || sel.rangeCount === 0 || sel.isCollapsed || menuOpen.current) { closeBar(); return }
      if (!barSelection.current) {
        // Antes de ler a conversa inteira: algum extremo precisa estar nela.
        const inChat = (n: Node | null) => !!n && root.contains(n)
        const selection = inChat(sel.anchorNode) || inChat(sel.focusNode) ? readChatSelection(root, sel) : null
        if (!selection) { closeBar(); return }
        barSelection.current = withMark(root, selection, terminal.current)
      }
      setBar({ rect: selectionRect(sel), selection: barSelection.current })
    }
    const restart = () => {
      clearTimeout(timer)
      timer = setTimeout(settle, BAR_SETTLE_MS)
    }
    const onSelectionChange = () => {
      barSelection.current = null
      restart()
    }
    // `scroll` não borbulha: escuta em captura e confere a rolagem da conversa.
    // Sem barrinha, cada rolagem custa só a conferência da referência.
    const onScroll = (e: Event) => {
      if (!barSelection.current || e.target !== scrollerRef.current) return
      setBar(null)
      restart()
    }

    document.addEventListener('selectionchange', onSelectionChange)
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => {
      clearTimeout(timer)
      closeBar() // o mouse virou o ponteiro principal: a barrinha não fica órfã
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('scroll', onScroll, { capture: true })
    }
  }, [coarse, scrollerRef, closeBar])

  return { menu, open, close, bar, closeBar }
}
