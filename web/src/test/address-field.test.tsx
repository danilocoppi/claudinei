import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { AddressField, addressParts } from '../browser/AddressField'

// O endereço do navegador integrado: a origem à primeira vista, o endereço inteiro ao tocar nele.
afterEach(cleanup)

describe('addressParts', () => {
  it.each([
    ['https://loja.exemplo/checkout?a=1#b', '', 'loja.exemplo', '/checkout?a=1#b'],
    ['https://loja.exemplo/', '', 'loja.exemplo', ''],
    ['http://127.0.0.1:5173/', 'http://', '127.0.0.1:5173', ''],
    ['http://[::1]:3000/x', 'http://', '[::1]:3000', '/x'],
    // O nome antes do @ é do usuário, não do site.
    ['https://banco.exemplo@outro.exemplo/entrar', '', 'outro.exemplo', '/entrar'],
    // Letras de outro alfabeto parecidas com as nossas aparecem como são.
    ['https://l\u043eja.exemplo/', '', 'xn--lja-sed.exemplo', ''],
    ['about:blank', '', '', 'about:blank'],
    ['data:text/html,https://banco.exemplo', '', '', 'data:text/html,https://banco.exemplo'],
    ['', '', '', ''],
  ])('%s', (url, scheme, origin, rest) => expect(addressParts(url)).toEqual({ scheme, origin, rest }))
})

describe('AddressField', () => {
  const show = (url = 'https://loja.exemplo/checkout?pedido=1') => {
    const onGo = vi.fn(), view = render(<AddressField url={url} onGo={onGo} />)
    return { onGo, view, field: screen.getByRole('textbox', { name: 'Endereço' }) as HTMLTextAreaElement }
  }
  const shown = (view: ReturnType<typeof render>) => view.container.querySelector('.browser-addr__shown')!

  it('o campo tem sempre o endereço todo; o que se vê parado é só para os olhos', () => {
    const { view, field } = show()
    expect(field.value).toBe('https://loja.exemplo/checkout?pedido=1')
    expect(field.title).toBe(field.value)
    expect(shown(view).getAttribute('aria-hidden')).toBe('true')
    expect([shown(view).querySelector('.browser-addr__origin')!.textContent, shown(view).textContent]).toEqual(['loja.exemplo', 'loja.exemplo/checkout?pedido=1'])
  })

  it('o foco pelo teclado e o primeiro toque selecionam tudo; o segundo toque põe o cursor', () => {
    const { field } = show()
    const selection = () => [field.selectionStart, field.selectionEnd]
    field.focus()
    expect(selection()).toEqual([0, field.value.length])
    field.blur()
    const tap = (at: number) => { fireEvent.pointerDown(field); field.focus(); field.setSelectionRange(at, at); fireEvent.click(field) }
    tap(3)
    expect(selection()).toEqual([0, field.value.length])
    tap(5)
    expect(selection()).toEqual([5, 5])
  })

  it('Enter vai uma vez, sem as quebras de linha coladas; Esc e sair do campo desistem', () => {
    const { onGo, field } = show()
    field.focus()
    fireEvent.change(field, { target: { value: ' outro.exemplo/\nentrada\r\n' } })
    expect(field.value).toBe(' outro.exemplo/entrada')
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(onGo.mock.calls).toEqual([['outro.exemplo/entrada']])
    expect([field.value, document.activeElement === field]).toEqual(['https://loja.exemplo/checkout?pedido=1', false])
    field.focus()
    fireEvent.change(field, { target: { value: 'quase' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect([field.value, onGo.mock.calls.length]).toEqual(['https://loja.exemplo/checkout?pedido=1', 1])
  })

  it('o Enter que confirma a composição não navega, e o do teclado virtual sem tecla navega', () => {
    const { onGo, field } = show()
    field.focus()
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
    expect(onGo).not.toHaveBeenCalled()
    const typed = createEvent.input(field, { target: { value: 'outro.exemplo\n' }, inputType: 'insertLineBreak' })
    fireEvent(field, typed)
    expect(onGo.mock.calls).toEqual([['outro.exemplo']])
  })

  it('a página que muda enquanto ninguém edita troca o endereço', () => {
    const { view, onGo, field } = show()
    view.rerender(<AddressField url="http://192.168.0.10:5173/" onGo={onGo} />)
    expect([field.value, shown(view).textContent]).toEqual(['http://192.168.0.10:5173/', 'http://192.168.0.10:5173'])
  })
})
