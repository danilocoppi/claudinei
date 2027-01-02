import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ChatDock } from '../components/ChatDock'
import { UsageLimitNotice } from '../components/UsageLimitNotice'
import { QueuePanel } from '../components/QueuePanel'
import { ChatView } from '../components/ChatView'
import { PermissionCard } from '../components/PermissionCard'
import { ReauthBanner } from '../components/ReauthBanner'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import type { SessionInfo } from '../types'

const initial = useStore.getState()
const card = (label: string, note?: string) => <div key={label} className={'c-' + label} data-dock={label} data-note={note}><b className="dock-title">Título de {label}</b><button>Decidir {label}</button></div>
/** jsdom não mede: a lista passa da altura, ou não. */
const crowded = (yes: boolean) => vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => yes ? 900 : 0)
const Room = ({ cards }: { cards: React.ReactNode[] }) => <div className="chat-main"><ChatDock>{cards}</ChatDock><textarea className="chat-compose__area" /></div>
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useStore.setState(initial, true) })

describe('área dos cartões', () => {
  it('sem caber, lista todos com prazo e leva o foco ao cartão, nunca a um botão', () => {
    crowded(true)
    render(<Room cards={[card('Pergunta'), card('Permissão', '8 min'), card('≡', '3')]} />)
    const chips = [...document.querySelectorAll('.chat-dock__index button')]
    expect(chips.map(c => c.textContent)).toEqual(['Pergunta', 'Permissão8 min', '≡3'])
    fireEvent.click(screen.getByRole('button', { name: 'Título de Permissão · 8 min' }))
    expect(document.activeElement!.className).toBe('c-Permissão')
  })

  it('cabendo, ou com um cartão só, não há índice; vazia, a conversa não reserva altura', () => {
    crowded(false)
    const view = render(<Room cards={[card('a'), card('b')]} />)
    expect(document.querySelector('.chat-dock__index')).toBeNull()
    expect(document.querySelector('.chat-main')!.hasAttribute('data-docked')).toBe(true)
    view.unmount()
    crowded(true)
    const one = render(<Room cards={[card('a')]} />)
    expect(document.querySelector('.chat-dock__index')).toBeNull()
    one.unmount()
    render(<Room cards={[]} />)
    expect(document.querySelector('.chat-main')!.hasAttribute('data-docked')).toBe(false)
  })

  it('o prazo que anda chega ao índice', async () => {
    crowded(true)
    const view = render(<Room cards={[card('a', '2 min'), card('b')]} />)
    view.rerender(<Room cards={[card('a', '<1 min'), card('b')]} />)
    await settle()
    expect(document.querySelector('.chat-dock__index')!.textContent).toBe('a<1 minb')
  })

  it('ao sair o cartão em foco, o foco vai ao que ficou no lugar; sem nenhum, ao campo; e os cliques esperam', async () => {
    const view = render(<Room cards={[card('a'), card('b')]} />)
    screen.getByText('Decidir a').focus()
    view.rerender(<Room cards={[card('b')]} />)
    await settle()
    expect(document.activeElement!.className).toBe('c-b')
    expect(document.querySelector<HTMLElement>('.chat-dock__list')!.dataset.settling).toBeDefined()
    view.rerender(<Room cards={[]} />)
    await settle()
    expect(document.activeElement!.className).toBe('chat-compose__area')
  })

  it('um pedido só se decide com o título e parte do conteúdo à vista', () => {
    const rect = (top: number, bottom: number) => ({ top, bottom, height: bottom - top, left: 0, right: 300, width: 300, x: 0, y: top, toJSON: () => ({}) })
    let shift = 0
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => 50)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.className === 'chat-dock__list') return rect(100, 400)
      const n = ['p-a', 'p-b'].indexOf(this.className)
      return n < 0 ? rect(0, 0) : rect(100 + n * 250 - shift, 340 + n * 250 - shift)
    })
    const ask = (id: string) => <div key={id} className={'p-' + id} data-dock={id}><div className="qpanel__head dock-title">{id}</div><div className="qpanel__body" /><div className="qpanel__foot"><button>ok {id}</button></div></div>
    render(<Room cards={[ask('a'), ask('b')]} />)
    const ready = () => [...document.querySelectorAll('[data-ready]')].map(e => e.className)
    // O segundo aparece só 50 px: nada de decidir ainda.
    expect(ready()).toEqual(['p-a'])
    shift = 120
    fireEvent.scroll(document.querySelector('.chat-dock__list')!)
    expect(ready()).toEqual(['p-b'])
  })

  it('quem já saiu do cartão não é puxado de volta', async () => {
    const view = render(<Room cards={[card('a'), card('b')]} />)
    screen.getByText('Decidir a').focus()
    document.querySelector<HTMLElement>('.chat-compose__area')!.focus()
    view.rerender(<Room cards={[card('b')]} />)
    await settle()
    expect(document.activeElement!.className).toBe('chat-compose__area')
  })
})

/**
 * Uma área de 300 px com duas licenças de 240 px, uma embaixo da outra, e a rolagem de
 * verdade: o que o navegador mede e o que ele acerta num ponto saem da mesma conta.
 */
describe('decidir só com o pedido à vista', () => {
  const at = Date.now(), SETTLE = 400
  let scroll = 0, over: Element | null = null
  const list = () => document.querySelector<HTMLElement>('.chat-dock__list')!
  const cards = () => [...document.querySelectorAll<HTMLElement>('.chat-dock__list > *')]
  const spot = (e: HTMLElement): [number, number] => {
    if (e === list()) return [100, 400]
    const card = cards().find(c => c.contains(e)), top = card ? 108 + cards().indexOf(card) * 248 - scroll : -1
    if (!card) return [0, 0]
    if (e === card) return [top, top + 240]
    const ready = card.hasAttribute('data-ready')
    if (e.closest('.qpanel__head')) { const y = Math.max(top, ready ? 100 : top); return [y, y + 50] }
    if (e.closest('.qpanel__foot')) { const y = ready ? Math.min(top + 190, 350) : top + 190; return [y, y + 50] }
    return [top + 60, top + 100]
  }
  // Lado a lado, como os botões do rodapé.
  const left = (e: Element) => [...e.parentElement!.children].indexOf(e) * 100
  const ask = (requestId: string) => <PermissionCard key={requestId} localId="s" pending={{ requestId, toolUseId: requestId, toolName: 'Bash', input: { command: 'rm ' + requestId }, rules: [], createdAt: at, expiresAt: at + 600_000 }} />
  const send = vi.fn()
  const show = (ids: string[], more: React.ReactNode = null) => <WsContext.Provider value={{ send }}><Room cards={[...ids.map(ask), more]} /></WsContext.Provider>
  const once = (n = 0) => screen.getAllByRole('button', { name: 'Permitir uma vez' })[n]
  const decided = () => send.mock.calls.map(([m]) => m.requestId + ' ' + m.decision)
  const move = (y: number) => { scroll = y; fireEvent.scroll(list()) }
  const wait = () => act(async () => { await new Promise(r => setTimeout(r, SETTLE + 20)) })

  beforeEach(() => {
    scroll = 0; over = null; send.mockClear()
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => 50)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const [top, bottom] = spot(this)
      return { top, bottom, height: bottom - top, left: left(this), right: left(this) + 100, width: 100, x: left(this), y: top, toJSON: () => ({}) }
    })
    Element.prototype.scrollIntoView = function (this: HTMLElement) { const i = cards().indexOf(this.closest<HTMLElement>('.chat-dock__list > *')!); if (i >= 0) scroll = i * 248 }
    document.elementFromPoint = (x, y) => {
      if (over) return over
      if (y < 100 || y > 400) return document.body
      return [...document.querySelectorAll<HTMLElement>('.chat-dock__list :is(button, .dock-title, input, textarea)')].find(e => { const [a, b] = spot(e); return y >= a && y <= b && x >= left(e) && x < left(e) + 100 }) ?? list()
    }
  })
  afterEach(() => { delete (Element.prototype as Partial<Element>).scrollIntoView; delete (document as Partial<Document>).elementFromPoint })

  it('fora da vista, o gesto só traz o pedido; outro, depois, decide uma vez', async () => {
    render(show(['a', 'b']))
    const button = once()
    button.focus()
    move(248)
    // O Enter, o Espaço e o leitor de tela chegam como um clique sem ponteiro.
    fireEvent.click(button)
    expect(decided()).toEqual([])
    expect(scroll).toBe(0)
    expect(document.activeElement).toBe(button)
    expect(document.querySelector('.chat-dock [aria-live]')!.textContent).toMatch(/Nada foi feito/)
    fireEvent.click(button)
    expect(decided()).toEqual([])
    await wait()
    fireEvent.click(button)
    fireEvent.click(button)
    expect(decided()).toEqual(['a once'])
    expect(document.querySelector('.chat-dock [aria-live]')!.textContent).toBe('')
  })

  it('à vista, o primeiro gesto decide, de teclado ou de ponteiro', () => {
    const view = render(show(['a', 'b']))
    fireEvent.click(once())
    view.unmount()
    render(show(['c', 'd']))
    fireEvent.click(once(), { detail: 1 })
    expect(decided()).toEqual(['a once', 'c once'])
  })

  it('coberto por outro painel, também não está à vista', () => {
    render(show(['a']))
    over = document.body
    fireEvent.click(once())
    expect(decided()).toEqual([])
  })

  it('quando um cartão sai, o teclado espera como o ponteiro', async () => {
    const view = render(show(['a', 'b']))
    move(248)
    const b = once(1)
    b.focus()
    view.rerender(show(['b']))
    scroll = 0
    await settle()
    fireEvent.click(b)
    expect(decided()).toEqual([])
    await wait()
    fireEvent.click(b)
    expect(decided()).toEqual(['b once'])
  })

  it('a tecla presa não vira outro gesto', () => {
    render(show(['a']))
    expect(fireEvent.keyDown(once(), { key: 'Enter' })).toBe(true)
    expect(fireEvent.keyDown(once(), { key: 'Enter', repeat: true })).toBe(false)
  })

  it('nem num campo que envia; no motivo da negativa, ela quebra a linha', () => {
    const enter = vi.fn()
    render(show(['a'], <div key="f" data-dock="f"><b className="dock-title">f</b><input aria-label="código" onKeyDown={enter} /></div>))
    move(248)
    fireEvent.keyDown(screen.getByLabelText('código'), { key: 'Enter', repeat: true })
    expect(enter).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByLabelText('código'), { key: 'Enter' })
    expect(enter).toHaveBeenCalledTimes(1)
    move(0)
    fireEvent.click(screen.getByRole('button', { name: 'Negar' }))
    move(248)
    expect(fireEvent.keyDown(screen.getByPlaceholderText('Motivo (opcional)'), { key: 'Enter', repeat: true })).toBe(true)
  })

  it('Enter num campo que envia: sem o campo à vista, só volta a ele, com o texto', async () => {
    const enter = vi.fn(), field = <div key="f" data-dock="f"><b className="dock-title">f</b><textarea aria-label="resposta" defaultValue="meu texto" onKeyDown={e => { if (e.key === 'Enter') enter() }} /></div>
    render(show(['a', 'b'], field))
    const box = screen.getByLabelText<HTMLTextAreaElement>('resposta')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect([enter.mock.calls.length, scroll, box.value]).toEqual([0, 496, 'meu texto'])
    await wait()
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(enter).toHaveBeenCalledTimes(1)
  })

  it('compor um acento ou quebrar a linha não passa por isso', () => {
    const keys = vi.fn()
    render(show(['a', 'b'], <div key="f" data-dock="f"><b className="dock-title">f</b><textarea aria-label="resposta" onKeyDown={keys} /></div>))
    fireEvent.keyDown(screen.getByLabelText('resposta'), { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(screen.getByLabelText('resposta'), { key: 'Enter', isComposing: true })
    expect(keys).toHaveBeenCalledTimes(2)
  })

  it('os avisos seguem a mesma regra, e marcar uma opção nunca é barrado', () => {
    render(show(['a', 'b'], [<ReauthBanner key="r" localId="s" expired />, <div key="o" data-dock="o"><input type="checkbox" aria-label="guardar" /></div>]))
    vi.mocked(fetch).mockClear()
    fireEvent.click(screen.getByLabelText('guardar'))
    expect(screen.getByLabelText<HTMLInputElement>('guardar').checked).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Reautenticar' }))
    expect(fetch).not.toHaveBeenCalled()
  })

  it('fora da área, em Precisa de mim, o cartão responde como antes', () => {
    render(<WsContext.Provider value={{ send }}>{ask('n')}</WsContext.Provider>)
    fireEvent.click(once())
    expect(decided()).toEqual(['n once'])
  })
})

describe('os cartões sobre o campo', () => {
  const engines = [{ id: 'claude', label: 'Claude Code', icon: 'claude', models: [], efforts: [], permissions: [], slashSource: 'none', slashCommands: [], midTurnInput: true }] as never
  it('uma ação principal por aviso: no limite, esperar a reabertura', () => {
    const limit = (resetsAt: number | null) => useStore.setState({ terminalStates: { '1:claude': { projectId: 1, engine: 'claude', usageLimit: { hitAt: 'x', resetsAt, action: 'none', origin: 'operator' } } } as never })
    limit(Math.floor(Date.now() / 1000) + 3600)
    render(<UsageLimitNotice projectId={1} engine="claude" />)
    const main = () => screen.getAllByRole('button').filter(b => !b.classList.contains('ghost')).map(b => b.textContent)
    expect(main()).toEqual(['Continuar quando reabrir'])
    act(() => limit(null))
    expect(main()).toEqual(['Continuar agora'])
  })

  it('o ⋯ da fila abre as ações de um item por vez', () => {
    useStore.setState({ queues: { '1:claude': { projectId: 1, engine: 'claude', paused: false, pauseReason: null, items: [1, 2].map(id => ({ id, text: 'msg ' + id, createdAt: '', via: 'chat' })) } } as never })
    render(<QueuePanel projectId={1} engine="claude" />)
    const more = screen.getAllByRole('button', { name: 'Opções' })
    fireEvent.click(more[0])
    expect(more.map(b => b.getAttribute('aria-expanded'))).toEqual(['true', 'false'])
    fireEvent.click(more[1])
    expect(more.map(b => b.getAttribute('aria-expanded'))).toEqual(['false', 'true'])
  })

  it('a ordem: o que o agente pediu, o que parou a sessão e, junto do campo, a fila; cada pedido diz de que aba é', () => {
    const at = Date.now()
    const session: SessionInfo = { localId: 's', projectId: 1, status: 'working', engine: 'claude', tabId: 'r', engineSessionId: 'e', updatedAt: '', authExpired: true,
      pendingQuestion: { toolUseId: 'q', questions: [{ question: 'Qual?', header: 'H', multiSelect: false, options: [] }] } as never,
      pendingPermissions: [{ requestId: 'p', toolUseId: 't', toolName: 'Bash', input: { command: 'ls' }, rules: [], createdAt: at, expiresAt: at + 90_000 }] }
    useStore.setState({ engines, me: { setupRequired: false, id: 1, username: 'u', isAdmin: true }, authStatus: 'ready', view: 'chat', activeLocalId: 's', sessions: { s: session },
      tabs: { 1: [{ tabId: 'r', engine: 'claude', name: 'Revisão', extra: false }] }, projects: [{ id: 1, name: 'Alpha', path: '/p', color: '#fff', icon: '📁' }],
      queues: { '1:claude': { projectId: 1, engine: 'claude', paused: false, pauseReason: null, items: [{ id: 1, text: 'msg', createdAt: '', via: 'chat' }] } } as never })
    render(<ChatView />)
    expect([...document.querySelectorAll<HTMLElement>('.chat-dock [data-dock]')].map(c => c.dataset.dock)).toEqual(['Pergunta', 'Permissão', '🔑', '≡'])
    expect([...document.querySelectorAll('.qpanel__from')].map(c => c.textContent)).toEqual(['Revisão · Claude Code', 'Revisão · Claude Code'])
    expect(document.querySelector('.qpanel__progress--soon')!.textContent).toBe('nega sozinho em 2 min')
    // O arquivo aberto e o campo ficam fora da área que rola.
    expect(document.querySelector('.chat-dock .chat-foot')).toBeNull()
  })
})
