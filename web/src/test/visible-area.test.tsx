import { act, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useVisibleArea } from '../useVisibleArea'

function Layer() {
  const ref = useRef<HTMLDivElement>(null)
  useVisibleArea(ref)
  return <div ref={ref} data-testid="camada"><input /><button /></div>
}
function phone(height = 664) {
  const view = Object.assign(new EventTarget(), { height, offsetTop: 0, scale: 1 })
  vi.stubGlobal('visualViewport', view)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(height)
  return { set: (next: object) => act(() => { Object.assign(view, next); view.dispatchEvent(new Event('resize')) }) }
}
const covered = (e: HTMLElement) => ['top', 'bottom'].map(k => e.style.getPropertyValue('--covered-' + k))
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('área que o teclado deixa livre', () => {
  it('no iPhone, o que o teclado cobre vira margem, e volta a zero ao fechar', () => {
    const view = phone(), layer = render(<Layer />).getByTestId('camada')
    expect(covered(layer)).toEqual(['0px', '0px'])
    view.set({ height: 330, offsetTop: 40 })
    expect(covered(layer)).toEqual(['40px', '294px'])
    view.set({ height: 664, offsetTop: 0 })
    expect(covered(layer)).toEqual(['0px', '0px'])
  })
  it('o campo em uso volta à vista quando o teclado abre, e não quando fecha', () => {
    const view = phone(), layer = render(<Layer />).getByTestId('camada'), field = layer.querySelector('input')!
    field.scrollIntoView = vi.fn(); field.focus()
    view.set({ height: 330 })
    expect(field.scrollIntoView).toHaveBeenCalledTimes(1)
    view.set({ height: 664 })
    expect(field.scrollIntoView).toHaveBeenCalledTimes(1)
  })
  it('com o foco num botão, o lugar da leitura não muda', () => {
    const view = phone(), button = render(<Layer />).getByTestId('camada').querySelector('button')!
    button.scrollIntoView = vi.fn(); button.focus()
    view.set({ height: 330 })
    expect(button.scrollIntoView).not.toHaveBeenCalled()
  })
  it('zoom de pinça não encolhe a janela', () => {
    const view = phone(), layer = render(<Layer />).getByTestId('camada')
    view.set({ height: 332, offsetTop: 120, scale: 2 })
    expect(covered(layer)).toEqual(['0px', '0px'])
  })
  it('sem visualViewport, nada quebra', () => {
    vi.stubGlobal('visualViewport', undefined)
    expect(covered(render(<Layer />).getByTestId('camada'))).toEqual(['', ''])
  })
})
