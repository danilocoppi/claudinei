import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import { Strip } from '../components/Strip'

// Cinco itens de 100 px numa faixa de 250: o jsdom não mede, então as medidas vêm daqui.
const size = (name: string, get: (this: HTMLElement) => number) => vi.spyOn(HTMLElement.prototype, name as 'offsetWidth', 'get').mockImplementation(get)
const at = (e: HTMLElement) => [...(e.parentElement?.children ?? [])].indexOf(e)
function measures(room = 250) {
  size('offsetWidth', () => 100); size('offsetLeft', function () { return at(this) * 100 })
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => room)
  vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) { return Math.max(room, this.children.length * 100) })
}
const five = (on = 0) => <Strip role="tablist" current={String(on)}>{[0, 1, 2, 3, 4].map(i => <button key={i} role="tab" aria-selected={i === on}>{'aba ' + i}</button>)}</Strip>
const edge = () => document.querySelector<HTMLButtonElement>('.strip__edge')
afterEach(() => vi.restoreAllMocks())

describe('faixa que rola de lado', () => {
  it('conta os itens de fora e diz para que lado estão', () => {
    measures()
    const view = render(five()), row = view.getByRole('tablist')
    expect(edge()?.textContent).toBe('3›')
    expect(edge()?.getAttribute('aria-label')).toMatch(/3/)
    act(() => { row.scrollLeft = 100; fireEvent.scroll(row) })
    expect(edge()?.textContent).toBe('‹3›')
  })
  it('o aviso anda até o fim e de lá volta ao começo', () => {
    measures()
    const view = render(five()), row = view.getByRole('tablist')
    fireEvent.click(edge()!); fireEvent.scroll(row)
    expect(row.scrollLeft).toBe(200)
    act(() => { row.scrollLeft = 250; fireEvent.scroll(row) })
    expect(edge()?.textContent).toBe('‹3')
    fireEvent.click(edge()!)
    expect(row.scrollLeft).toBe(0)
  })
  it('o item marcado volta à vista quando muda, e só então', () => {
    measures()
    const view = render(five()), row = view.getByRole('tablist')
    view.rerender(five(4))
    expect(row.scrollLeft).toBe(325)
    row.scrollLeft = 0
    view.rerender(five(4))
    expect(row.scrollLeft).toBe(0)
  })
  it('o Tab traz inteiro o item em que para', () => {
    measures()
    const view = render(five()), row = view.getByRole('tablist'), third = view.getByText('aba 2')
    third.focus(); fireEvent.keyUp(third, { key: 'Tab' })
    expect(row.scrollLeft).toBe(125)
  })
  it('sem nada fora, não há aviso; e ele fica fora do Tab', () => {
    measures(600)
    const view = render(five())
    expect(edge()).toBeNull()
    view.unmount(); vi.restoreAllMocks(); measures()
    render(five())
    expect(edge()?.tabIndex).toBe(-1)
  })
})
