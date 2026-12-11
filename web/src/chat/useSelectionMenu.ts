import { useCallback, useEffect, useState, type RefObject } from 'react'
import { readChatSelection, type ChatSelection } from './selection'

/** O menu aberto: onde ele nasce (coordenadas da janela) e o trecho lido ao abrir. */
export interface SelectionMenuState { x: number; y: number; selection: ChatSelection }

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

/**
 * O menu do clique direito sobre um trecho selecionado na conversa de
 * `scrollerRef`. Só o `contextmenu` (e a tecla de menu) lê a seleção: nada
 * escuta `selectionchange`, para não pôr trabalho em cada arrasto do mouse.
 *
 * Sem seleção no texto de uma mensagem, o clique direito segue nativo (sem
 * `preventDefault`). Os ouvintes ficam no documento e conferem a rolagem na
 * hora do evento: a lista virtual troca o elemento da rolagem ao trocar de
 * terminal, e um ouvinte preso ao elemento antigo ficaria surdo.
 *
 * Fecha ao trocar de terminal (`localId`) e quando o operador rola a conversa
 * (roda do mouse ou toque); o Esc, o clique fora e o acionar de uma ação são
 * do próprio `SelectionMenu`. A rolagem que a conversa faz sozinha (seguir o
 * fim enquanto o agente escreve) não fecha: o menu age sobre o trecho lido ao
 * abrir, não sobre a posição dele na tela.
 */
export function useSelectionMenu(scrollerRef: RefObject<HTMLElement | null>, localId: string): {
  menu: SelectionMenuState | null
  open(s: SelectionMenuState): void
  close(): void
} {
  const [menu, setMenu] = useState<SelectionMenuState | null>(null)
  const open = useCallback((s: SelectionMenuState) => setMenu(s), [])
  const close = useCallback(() => setMenu(null), [])

  useEffect(() => { setMenu(null) }, [localId])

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
      const selection = readChatSelection(root, window.getSelection())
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
      setMenu({ ...selectionEndPoint(sel, root), selection })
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

  return { menu, open, close }
}
