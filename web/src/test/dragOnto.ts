import { vi } from 'vitest'
import { createEvent, fireEvent } from '@testing-library/react'

/** Arrasta `from` e solta em `to`, com o cursor na fração `at` da altura dele (o jsdom não mede nada). */
export function dragOnto(from: Element, to: Element, at: number, drop = true) {
  const box = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ y: 100, width: 200, height: 40 }))
  const fire = (kind: 'dragOver' | 'drop') => {
    const e = createEvent[kind](to)
    Object.defineProperty(e, 'clientY', { value: 100 + 40 * at })
    return fireEvent(to, e)
  }
  fireEvent.dragStart(from)
  const refused = fire('dragOver')
  if (drop) fire('drop')
  box.mockRestore()
  return !refused
}
