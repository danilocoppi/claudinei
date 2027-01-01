import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ChatDock } from '../components/ChatDock'
import { UsageLimitNotice } from '../components/UsageLimitNotice'
import { QueuePanel } from '../components/QueuePanel'
import { ChatView } from '../components/ChatView'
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
    expect(document.querySelector<HTMLElement>('.chat-dock__list')!.dataset.settling).toBe('')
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
