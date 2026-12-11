import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { ScreenRect, SelectionBarState, SelectionMenuState } from '../chat/useSelectionMenu'
import { useSelectionActions } from './SelectionMenu'

/** Respiro entre a barrinha e a borda da área visível. */
const EDGE_MARGIN = 8
/**
 * Distância entre a seleção e a barrinha: as alças de arrastar a seleção ficam
 * penduradas logo abaixo (e, no iPhone, a do começo logo acima) do texto.
 */
const HANDLE_GAP = 28

/** As ações da barrinha, na ordem, com o rótulo curto de cada uma. */
const BAR_ACTIONS = [
  { key: 'quote', label: 'selection.bar.quote' },
  { key: 'talk', label: 'selection.menu.talk' },
  { key: 'explain', label: 'selection.bar.explain' },
] as const

/**
 * Onde a barrinha fica (canto de cima à esquerda, coordenadas da janela):
 * abaixo da seleção, longe das alças e do menu do sistema (que o celular abre
 * acima dela); acima quando não cabe abaixo; com a seleção maior que a tela,
 * no pé da área visível; com ela já acima da tela, no topo. Na horizontal, centrada na seleção, sem sair da área
 * visível (`view`, que no zoom do celular é só um pedaço da página).
 */
export function placeSelectionBar(
  rect: ScreenRect,
  size: { width: number; height: number },
  view: { left: number; top: number; width: number; height: number },
): { left: number; top: number } {
  const minTop = view.top + EDGE_MARGIN
  const maxTop = view.top + view.height - EDGE_MARGIN - size.height
  const below = rect.bottom + HANDLE_GAP
  const above = rect.top - HANDLE_GAP - size.height
  const top = below <= maxTop ? Math.max(minTop, below) : above >= minTop ? above : Math.max(minTop, maxTop)
  const minLeft = view.left + EDGE_MARGIN
  const maxLeft = view.left + view.width - EDGE_MARGIN - size.width
  const centered = (rect.left + rect.right) / 2 - size.width / 2
  return { left: Math.max(minLeft, Math.min(centered, maxLeft)), top }
}

/**
 * A barrinha que aparece junto de um trecho selecionado pelo toque: Citar,
 * Conversar sobre, Explicar e Mais (o `SelectionMenu` completo, via `onMore`).
 * As ações são as do menu (`useSelectionActions`), com os mesmos motivos de
 * estarem desligadas, e agem sobre o trecho lido quando a seleção assentou.
 *
 * O `pointerdown` sem o padrão segura a seleção no toque do botão; o clique
 * segue normal.
 */
export function SelectionBar({ state, localId, onClose, onMore }: {
  state: SelectionBarState
  localId: string
  onClose(): void
  onMore(menu: SelectionMenuState): void
}) {
  const { t } = useTranslation()
  const { groups } = useSelectionActions(state.selection, localId, onClose)
  const ref = useRef<HTMLDivElement>(null)

  // Posiciona uma vez por seleção assentada: a barrinha some ao rolar e volta medida de novo.
  useLayoutEffect(() => {
    const el = ref.current!
    const vv = window.visualViewport
    const box = el.getBoundingClientRect()
    const at = placeSelectionBar(state.rect, { width: box.width, height: box.height }, {
      left: vv?.offsetLeft ?? 0,
      top: vv?.offsetTop ?? 0,
      width: vv?.width ?? window.innerWidth,
      height: vv?.height ?? window.innerHeight,
    })
    el.style.left = `${at.left}px`
    el.style.top = `${at.top}px`
  }, [state.rect])

  const actions = groups.flat()
  const more = () => {
    const box = ref.current!.getBoundingClientRect()
    onMore({ x: box.left, y: box.top, selection: state.selection })
  }

  return createPortal(
    <div ref={ref} role="toolbar" aria-label={t('selection.bar.label')} className="sel-bar"
         onPointerDown={(e) => e.preventDefault()} onContextMenu={(e) => e.preventDefault()}>
      {BAR_ACTIONS.map(({ key, label }) => {
        const action = actions.find((a) => a.key === key)!
        return (
          <button key={key} type="button" className="sel-bar__btn" disabled={!!action.off}
                  title={action.off ?? undefined} onClick={action.run}>
            {t(label)}
          </button>
        )
      })}
      <button type="button" className="sel-bar__btn" onClick={more}>{t('selection.bar.more')}</button>
    </div>,
    document.body,
  )
}
