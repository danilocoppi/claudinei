import { chatListRef, chatUserScroll } from './listHandle'
import { nodeIndexOfItem, nodeKey } from './nodes'
import type { ChatRow } from './rows'

type Anchor = { key: string; offset: number }

export function anchor(el: HTMLElement): Anchor | undefined {
  const top = el.getBoundingClientRect().top
  for (const entry of el.querySelectorAll<HTMLElement>('.chat-entry[data-key]')) {
    const box = entry.getBoundingClientRect()
    if (box.bottom > top) return { key: entry.dataset.key!, offset: top - box.top }
  }
}

export function anchorTarget(rows: ChatRow[], saved: Anchor) {
  const index = nodeIndexOfItem(rows, saved.key.replace(/^[sg]:/, ''))
  if (index < 0) return
  // Uma mensagem longa pode ter virado apenas o cabeçalho, e vice-versa.
  const header = saved.key.startsWith('s:') && index > 0 && nodeKey(rows[index - 1]) === saved.key
  const at = header ? index - 1 : index
  const key = nodeKey(rows[at])
  return { index: at, align: 'start' as const, key, offset: key === saved.key ? saved.offset : 0 }
}

type Target = NonNullable<ReturnType<typeof anchorTarget>>
  | { index: number; align: 'center'; key: string }
  | { index: 'LAST'; align: 'end' }

const jumps = new WeakMap<HTMLElement,number>()
/** O Virtuoso estima a altura antes do ResizeObserver. Reencontrar a
 * mensagem (inclusive dentro de um grupo) por um número limitado de
 * quadros. Um gesto ou salto novo sempre tem precedência. */
export function settleScroll(el: HTMLElement, target: Target, valid = () => true, list = chatListRef) {
  const mine = (jumps.get(el) ?? 0) + 1
  jumps.set(el,mine)
  const gestures = chatUserScroll.n
  let attempts = 0
  const adjust = () => {
    if (!el.isConnected || mine !== jumps.get(el) || (list === chatListRef && gestures !== chatUserScroll.n) || !valid()) return
    if (target.align === 'end') {
      list.current?.scrollToIndex(target)
      return
    }
    const view = el.getBoundingClientRect()
    const center = target.align === 'center'
    const entry = center
      ? [...el.querySelectorAll<HTMLElement>('[data-message-key]')].find(e => e.dataset.messageKey === target.key)
      : [...el.querySelectorAll<HTMLElement>('.chat-entry')].find(e => e.dataset.key === target.key)
    if (!attempts || (!entry && view.height && attempts % 3 === 0)) {
      list.current?.scrollToIndex(center ? { index: target.index, align: 'center' } : target)
    } else if (entry && view.height) {
      const box = entry.getBoundingClientRect()
      const error = box.top - view.top + (center ? Math.min(0, (box.height - view.height) / 2) : target.offset)
      if (Math.abs(error) > 0.5) el.scrollTop += error
    }
    if (++attempts < 12) frame = requestAnimationFrame(adjust)
  }
  let frame = requestAnimationFrame(adjust)
  return () => cancelAnimationFrame(frame)
}
