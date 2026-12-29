import { Fragment, useEffect, useRef, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ViewportPopover } from './ViewportPopover'

/** Um item do menu: `off` é o motivo de estar desligado (vira o `title`); ausente ou null, ativo. */
export interface PopupItem {
  key: string
  label: string
  danger?: boolean
  off?: string | null
  run: () => void
}

/**
 * Menu pequeno de ações num ponto da tela (portal no `body`, dentro da área
 * visível): os grupos separados por um traço, os desligados com o motivo no
 * `title`. O foco vai ao primeiro item; setas, Home e End percorrem; Enter e
 * espaço acionam; Esc e clique fora chamam `onClose` (o clique segue para
 * onde foi dado). Mesmo visual do menu do trecho (`.sel-menu`).
 *
 * `opener`: quem abriu o menu (sem ele, o que tinha o foco ao abrir). Ao
 * fechar, por Esc ou depois de uma escolha, o foco volta para ele se ficou
 * sem dono. Dado explicitamente, o `pointerdown` nele não fecha o menu: é
 * dele, que decide (a caixinha que abriu o menu o fecha no clique).
 */
export function ActionPopup({ x, y, minWidth, label, groups, error, opener, onClose }: {
  x: number
  y: number
  minWidth: number
  label: string
  groups: PopupItem[][]
  error?: string | null
  opener?: HTMLElement | null
  onClose(): void
}) {
  const box = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    const el = box.current
    const back = opener ?? (document.activeElement as HTMLElement | null)
    el?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true })
    // Esc em captura: fecha só este menu, antes de outro ouvinte ver a tecla.
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault(); e.stopPropagation()
      closeRef.current()
    }
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node)) return
      if (el?.contains(e.target) || opener?.contains(e.target)) return
      closeRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
      // Focado no menu que saiu (ou em nada): volta a quem abriu. Foco que uma
      // ação já levou a outro lugar (o campo da conversa) fica onde está.
      const now = document.activeElement
      if (back?.isConnected && back !== document.body && (!now || now === document.body || el?.contains(now))) {
        back.focus({ preventScroll: true })
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ouvintes do menu aberto; `opener` é o de quando abriu
  }, [])

  const act = (item: PopupItem) => { if (!item.off) item.run() }

  const onItemKey = (e: KeyboardEvent<HTMLDivElement>, item: PopupItem) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(item); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return
    e.preventDefault()
    const all = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
    const at = all.indexOf(e.currentTarget)
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1
      : (at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length
    all[next]?.focus()
  }

  return createPortal(
    <ViewportPopover x={x} y={y} minWidth={minWidth}>
      <div ref={box} role="menu" aria-label={label} className="sel-menu"
           onContextMenu={(e) => e.preventDefault()}>
        {groups.map((group, gi) => (
          <Fragment key={gi}>
            {gi > 0 && <div className="sess-pop__sep" role="separator" />}
            {group.map((item) => (
              <div key={item.key} role="menuitem" tabIndex={-1}
                   className={`sess-pop__item${item.off ? ' sess-pop__item--off' : item.danger ? ' sess-pop__item--danger' : ''}`}
                   aria-disabled={item.off ? true : undefined} title={item.off ?? undefined}
                   onClick={() => act(item)} onKeyDown={(e) => onItemKey(e, item)}>
                {item.label}
              </div>
            ))}
          </Fragment>
        ))}
        {error && <div className="sess-pop__error sel-menu__error" role="alert">{error}</div>}
      </div>
    </ViewportPopover>,
    document.body,
  )
}
