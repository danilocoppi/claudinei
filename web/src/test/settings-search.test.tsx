import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppearancePanel } from '../components/AppearancePanel'
import { UserMenu } from '../components/UserMenu'
import { findSpots, type Spot } from '../components/SettingsSearch'
import { DEFAULT_APPEARANCE } from '../appearance'
import { useStore } from '../store'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
const puts: unknown[] = []
beforeEach(() => {
  puts.length = 0
  useStore.setState({ appearance: DEFAULT_APPEARANCE, authStatus: 'ready', engines: [], me: { setupRequired: false, id: 1, username: 'root', isAdmin: true } } as never)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (init?.method === 'PUT') puts.push([String(url), JSON.parse(String(init.body))])
    if (String(url).endsWith('/local-apps/terminals')) return json({ options: [{ id: 'kitty', label: 'kitty' }], chosen: null })
    if (String(url).endsWith('/default-folder')) return json({ path: null, effective: '/home/u', missing: false })
    return json({ appearance: { ...DEFAULT_APPEARANCE, density: 'compact' } })
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })
const open = (onClose = () => {}) => { render(<AppearancePanel onClose={onClose} />); return screen.getByTestId('ap-search') as HTMLInputElement }
const type = (value: string) => fireEvent.change(screen.getByTestId('ap-search'), { target: { value } })
const names = () => [...document.querySelectorAll('.ap-found li')].map((e) => e.querySelector('span')!.textContent)
const on = () => document.querySelector('[role=tab][aria-selected=true]')?.textContent

describe('achar uma configuração', () => {
  it('sem acento nem caixa, todas as palavras contam, e quem tem no nome vem antes', () => {
    const spots: Spot[] = [{ id: 'a', label: 'Efeito', where: 'Aparência', text: 'mexe na densidade' }, { id: 'b', label: 'Densidade', where: 'Aparência' }, { id: 'c', label: 'Prazo das licenças', where: '⚙' }]
    expect(findSpots(spots, 'DENSIDADE').map((s) => s.id)).toEqual(['b', 'a'])
    expect(findSpots(spots, 'licenca prazo').map((s) => s.id)).toEqual(['c'])
    expect(findSpots(spots, 'aparencia efeito').map((s) => s.id)).toEqual(['a'])
    expect(findSpots(spots, 'densidades').map((s) => s.id)).toEqual(['b', 'a'])
    expect(findSpots(spots, '   ')).toEqual([])
  })

  it('Enter leva ao ajuste: abre a aba, dá o foco e marca o lugar', () => {
    open()
    type('microfone')
    // O mesmo nome em dois lugares: o lugar, ao lado, é que os distingue.
    const same = [...document.querySelectorAll('.ap-found li')].filter((e) => e.querySelector('span')!.textContent === 'Microfone')
    expect(same.map((e) => e.querySelector('small')!.textContent)).toEqual(['Voz', 'Atalhos'])
    fireEvent.click(same[1].querySelector('button')!)
    expect(on()).toBe('Atalhos')
    type('densidade')
    expect(names()[0]).toBe('Densidade')
    fireEvent.keyDown(screen.getByTestId('ap-search'), { key: 'Enter' })
    expect(on()).toBe('Aparência')
    expect(document.activeElement?.closest('[data-set]')?.getAttribute('data-set')).toBe('density')
    expect(document.querySelector('[data-found]')?.getAttribute('data-set')).toBe('density')
    expect((screen.getByTestId('ap-search') as HTMLInputElement).value).toBe('')
  })

  it('acha pela palavra que a pessoa usaria, e diz quando não há nada', async () => {
    open()
    await screen.findByTestId('ap-tab-terminals')
    type('diretório'); expect(names()).toEqual([])
    expect(screen.getByRole('status').textContent).toMatch(/Nada encontrado/)
    type('blur'); expect(names()).toEqual(['Efeito de vidro'])
    type('mascote'); expect(names()).toEqual(['Personagens dos terminais'])
    type('pasta'); expect(names()).toContain('Pasta padrão')
  })

  it('o que mora no menu da conta abre por cima, e o rascunho daqui continua', async () => {
    render(<UserMenu />)
    open()
    fireEvent.click(screen.getByTestId('density-compact'))
    type('motores')
    fireEvent.keyDown(screen.getByTestId('ap-search'), { key: 'ArrowDown' })
    expect(document.activeElement?.textContent).toBe('MotoresNo menu da conta')
    fireEvent.click(document.activeElement!)
    await screen.findByRole('dialog', { name: 'Motores' })
    expect(screen.getByTestId('appearance-panel')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Motores' })).toBeNull())
    expect(document.activeElement?.textContent).toMatch(/^Motores/)
    fireEvent.click(screen.getByText('Salvar'))
    await waitFor(() => expect(puts).toEqual([['/api/prefs', { appearance: { ...DEFAULT_APPEARANCE, density: 'compact' } }]]))
  })

  it('o que depende de uma conversa diz onde fica, sem fingir que abre', () => {
    open()
    type('auto-compactar')
    const row = document.querySelector('.ap-found li')!
    expect(row.textContent).toMatch(/Auto-compactar em⚙ Controles da sessão/)
    expect(row.querySelector('button')).toBeNull()
  })

  it('quem não administra não vê o que não pode mudar', () => {
    useStore.setState({ me: { setupRequired: false, id: 2, username: 'ana', isAdmin: false } } as never)
    open()
    type('usuários'); expect(names()).toEqual([])
    type('senha'); expect(names()).toEqual(['Trocar senha'])
    expect(screen.queryByTestId('ap-tab-remote')).toBeNull()
  })
})

describe('teclado e rascunho', () => {
  it('as setas andam nas abas e na lista; Esc limpa a busca antes de fechar', async () => {
    const close = vi.fn(), field = open(close)
    await screen.findByTestId('ap-tab-terminals')
    screen.getByTestId('ap-tab-appearance').focus()
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect([on(), document.activeElement?.textContent]).toEqual(['Atalhos', 'Atalhos'])
    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    expect(on()).toBe('Controle remoto')
    type('fonte'); field.focus()
    fireEvent.keyDown(field, { key: 'ArrowDown' })
    expect(document.activeElement?.textContent).toMatch(/^Fonte/)
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(field)
    fireEvent.keyDown(field, { key: 'Escape' })
    expect([field.value, close.mock.calls.length]).toEqual(['', 0])
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('numa aba que grava na hora, Salvar só aparece se algo de outra aba ainda espera', async () => {
    open()
    fireEvent.click(await screen.findByTestId('ap-tab-terminals'))
    expect(screen.queryByText('Salvar')).toBeNull()
    expect(screen.getByText(/valem na hora/)).toBeTruthy()
    fireEvent.click(screen.getByTestId('ap-tab-appearance'))
    fireEvent.click(screen.getByTestId('glass-off'))
    fireEvent.click(screen.getByTestId('ap-tab-terminals'))
    expect(screen.getByText('Salvar')).toBeTruthy()
    expect(screen.getByText('Cancelar')).toBeTruthy()
  })

  it('ao fechar, o foco volta para quem abriu', () => {
    const opener = document.body.appendChild(document.createElement('button'))
    opener.focus()
    const view = render(<AppearancePanel onClose={() => {}} />)
    expect(document.activeElement).not.toBe(opener)
    act(() => view.unmount())
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })
})
