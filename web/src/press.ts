import type { KeyboardEvent } from 'react'

/**
 * Para o que já é clicável e não pode virar um <button>: os nomes ficam dentro de
 * linhas que se arrastam, e o Firefox não começa um arraste a partir de um botão.
 * Enter e Espaço disparam o clique do próprio elemento, que sobe até a linha.
 */
export const pressable = {
  role: 'button' as const,
  tabIndex: 0,
  onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
    e.preventDefault()
    if (!e.repeat) e.currentTarget.click()
  },
}

/** ↑ e ↓ andam pelos itens marcados com `data-nav`, na ordem em que aparecem. */
export function arrowNav(e: KeyboardEvent<HTMLElement>, keys: readonly [back: string, next: string] = ['ArrowUp', 'ArrowDown']) {
  const step = keys.indexOf(e.key)
  const from = (e.target as HTMLElement).closest?.('[data-nav]')
  if (step < 0 || !from || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-nav]')]
  const to = items[items.indexOf(from as HTMLElement) + (step ? 1 : -1)]
  e.preventDefault()
  to?.focus()
}
