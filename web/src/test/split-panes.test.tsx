import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
vi.mock('../notifications', () => ({ initNotifications: vi.fn(), notifySessionChange: vi.fn(), notifyQuestion: vi.fn() }))
vi.mock('../components/TerminalView', () => ({ TerminalView: ({ localId }: { localId?: string }) => <div data-testid="raw">{localId ?? 'tela inteira'}</div> }))
import App from '../App'
import { EngineTabs } from '../components/EngineTabs'
import { closeSplit, openBeside, splitBar, useStore } from '../store'
import { applyBrowserMessage, useBrowserStore } from '../browser/browserStore'
import { columnOf, secondColumn, useColumnStore } from '../browser/columnStore'
import { guardLeaving, held } from '../browser/leaving'
import type { EngineMeta, SessionInfo } from '../types'

/**
 * A tela dividida: o lado selecionado é o que muda, e cada lado tem cabeçalho,
 * Progresso, Navegador e Terminal Raw próprios.
 */
const engine = (id: string, label: string) => ({ id, label, icon: id, models: [''], efforts: ['auto'], permissions: ['default'], slashSource: 'protocol', slashCommands: [] }) as unknown as EngineMeta
const sess = (localId: string, projectId: number, more: Partial<SessionInfo> = {}): SessionInfo =>
  ({ localId, projectId, engine: 'claude', status: 'idle', engineSessionId: localId, tabId: localId, updatedAt: '', ...more })
const all = (...list: SessionInfo[]) => Object.fromEntries(list.map((s) => [s.localId, s]))
// Duas abas do mesmo motor no mesmo terminal (só o `tabId` as separa) e um segundo terminal.
const a = sess('a', 1), b = sess('b', 1, { extraTab: true }), c = sess('c', 2, { engine: 'codex' }), d = sess('d', 2)
const loja = { id: 1, name: 'Loja', path: '/l', color: '#fff', icon: '🛒' }, blog = { id: 2, name: 'Blog', path: '/b', color: '#fff', icon: '📰' }
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
let calls: string[]
const state = () => useStore.getState()
const shown = () => { const { view, activeLocalId, beside, besideFocused, rawIds } = state(); return { view, left: activeLocalId, right: beside, selected: besideFocused ? 'right' : 'left', raw: rawIds ?? [] } }

beforeEach(() => {
  window.HTMLElement.prototype.scrollIntoView = vi.fn()
  localStorage.clear(); calls = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input); calls.push((init?.method ?? 'GET') + ' ' + url)
    if (url.includes('/api/auth/me')) return json({ setupRequired: false, id: 1, username: 'u', isAdmin: true })
    if (url === '/api/projects') return json([loja, blog])
    if (url === '/api/engines') return json([engine('claude', 'Claude Code'), engine('codex', 'Codex')])
    if (url === '/api/browser/tabs') return json({ tabs: [] })
    if (url.includes('/progress')) return json({ progress: null, path: '' })
    if (url.includes('/history')) return json({ events: [], before: 0, atStart: true })
    if (url.includes('/browser')) return json({ ok: true })
    return json([])
  })
  useColumnStore.setState({ view: 'progress', previous: null, fullscreen: false, marks: {}, front: null, area: 0, phone: false })
  secondColumn.store.setState({ view: 'progress', previous: null, fullscreen: false, front: null, area: 0, phone: false })
  useBrowserStore.setState({ tabs: {}, failed: {} })
  useStore.setState({ me: { id: 1, isAdmin: true } as never, authStatus: 'ready', view: 'chat', activeLocalId: 'a', beside: undefined, besideFocused: false, besideColumn: false,
    splitSwapped: false, splitReady: false, rawIds: undefined, hiddenChatId: undefined, executorPanel: undefined, progressOpen: false, zen: false, chat: {}, unread: {}, tabs: {}, fieldRequests: {},
    sessions: all(a, b, c, d), projects: [loja, blog], engines: [engine('claude', 'Claude Code'), engine('codex', 'Codex')] })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => useStore.setState({ beside: undefined, authStatus: 'login' })) })

// A lista virtual ainda avisa o fim da rolagem depois de desmontada.
afterAll(() => new Promise((done) => setTimeout(done, 150)))

describe('o lado selecionado é o que muda', () => {
  it('a conversa nova entra no lado selecionado, e o outro não sai do lugar', () => {
    openBeside('b', null)
    state().openSession('c')
    expect(shown()).toMatchObject({ left: 'a', right: 'c', selected: 'right' })
    useStore.setState({ besideFocused: false })
    state().openSession('d')
    expect(shown()).toMatchObject({ left: 'd', right: 'c', selected: 'left' })
  })
  it('a que já está à vista é selecionada, em vez de ocupar os dois lados ou desfazer a divisão', () => {
    openBeside('b', null)
    state().openSession('a')
    expect(shown()).toMatchObject({ left: 'a', right: 'b', selected: 'left' })
    state().openSession('b')
    expect(shown()).toMatchObject({ left: 'a', right: 'b', selected: 'right' })
  })
  it('as abas de um lado trocam a dele, mesmo com o outro selecionado', () => {
    openBeside('b', null)
    state().openSession('c', false)
    expect(shown()).toMatchObject({ left: 'c', right: 'b' })
  })
  it('o menu da esquerda e um clique no texto de uma conversa dizem qual é o lado', async () => {
    useStore.setState({ beside: 'b' })
    render(<App />)
    await waitFor(() => expect(shown().selected).toBe('right'))
    fireEvent.pointerDown(document.querySelector('.chat-layout:not(.parallel-chat) .chat-scroll')!)
    expect(shown().selected).toBe('left')
    const card = [...document.querySelectorAll('.term-card__name')].find((e) => e.textContent === 'Blog')!
    expect(card.closest('.term-card')!.classList.contains('active')).toBe(false)
    fireEvent.pointerDown(document.querySelector('.parallel-chat .chat-scroll')!)
    fireEvent.click(card)
    expect(shown()).toMatchObject({ left: 'a', selected: 'right' })
    expect(state().sessions[shown().right!].projectId).toBe(2)
    await waitFor(() => expect(card.closest('.term-card')!.classList.contains('active')).toBe(true))
  })
})

describe('Terminal Raw de um lado', () => {
  it('ocupa só o lado dele e sai quando outra conversa entra ali', () => {
    openBeside('b', null)
    state().openTerminal('b')
    expect(shown()).toEqual({ view: 'chat', left: 'a', right: 'b', selected: 'right', raw: ['b'] })
    state().openTerminal('a')
    expect(shown()).toMatchObject({ view: 'chat', selected: 'left', raw: ['b', 'a'] })
    useStore.setState({ besideFocused: true })
    state().openSession('c')
    expect(shown()).toMatchObject({ right: 'c', raw: ['a'] })
  })
  it('sem divisão toma a tela inteira, e fechar a divisão mantém no terminal quem estava nele', () => {
    state().openTerminal('a')
    expect(shown()).toMatchObject({ view: 'terminal', left: 'a' })
    useStore.setState({ view: 'chat' })
    openBeside('b', null)
    state().openTerminal('a')
    closeSplit()
    expect(shown()).toEqual({ view: 'terminal', left: 'a', right: undefined, selected: 'left', raw: [] })
  })
  it('a conversa do outro lado continua em uso, e a que já roda no terminal abre nele', async () => {
    useStore.setState({ sessions: all(a, { ...b, status: 'in_terminal' }, c, d) })
    openBeside('b', null)
    render(<App />)
    const right = await waitFor(() => { const e = document.querySelector<HTMLElement>('.parallel-chat'); expect(e).toBeTruthy(); return e! })
    await waitFor(() => expect(within(right).getByTestId('raw').textContent).toBe('b'))
    expect(right.querySelector('textarea')).toBeNull()
    // Nada da conversa sobra atrás do terminal, e ela volta inteira.
    act(() => useStore.setState({ sessions: all(a, b, c, d), rawIds: [] }))
    await waitFor(() => expect(right.querySelectorAll('.chat-scroll-wrap')).toHaveLength(1))
    act(() => useStore.setState({ rawIds: ['b'] }))
    await waitFor(() => expect(within(right).getByTestId('raw')).toBeTruthy())
    expect(right.querySelectorAll('.chat-scroll-wrap, textarea')).toHaveLength(0)
    expect(document.querySelector('.chat-layout:not(.parallel-chat) textarea.chat-compose__area')).toBeTruthy()
    // Os botões do lado continuam à mão com o terminal aberto.
    expect(within(right).getByRole('button', { name: 'Acompanhamento' })).toBeTruthy()
  })
})

describe('cabeçalho', () => {
  const headers = () => ({ above: document.querySelectorAll('.split-bar .chat-header__project, .split-bar .engine-tabs').length,
    left: document.querySelectorAll('.chat-layout:not(.parallel-chat) .chat-header .engine-tabs').length, right: document.querySelectorAll('.parallel-chat .chat-header .engine-tabs').length })
  const tools = (side: string) => [...document.querySelectorAll(`${side} .chat-header > .hdr-btn`)].map((x) => x.getAttribute('aria-label'))
  it('um só em cima quando o terminal é o mesmo, e as abas agem no lado selecionado', async () => {
    useStore.setState({ beside: 'b', besideFocused: true, tabs: { 1: [{ tabId: 'a', name: 'Gestor', engine: 'claude' }, { tabId: 'b', name: 'Executor', engine: 'claude', extra: true }, { tabId: 'e', name: 'Terceira', engine: 'claude', extra: true }] as never },
      sessions: all(a, b, sess('e', 1, { extraTab: true }), c) })
    render(<App />)
    await waitFor(() => expect(headers()).toEqual({ above: 2, left: 0, right: 0 }))
    expect(splitBar(state())).toBe('shared')
    for (const side of ['.chat-layout:not(.parallel-chat)', '.parallel-chat']) expect(tools(side)).toEqual(['Acompanhamento', 'Navegador', 'Terminal Raw', 'Buscar na conversa'])
    expect([...document.querySelectorAll('.split-name')].map((e) => [e.textContent, e.getAttribute('aria-pressed')])).toEqual([['Gestor · Claude Code · ociosa', 'false'], ['Executor · Claude Code · ociosa', 'true']])
    fireEvent.click([...document.querySelectorAll<HTMLElement>('.split-bar .engine-tab__main')].find((e) => e.textContent!.includes('Terceira'))!)
    expect(shown()).toMatchObject({ left: 'a', right: 'e' })
    expect(document.querySelector('.split-bar .engine-tab--alongside')?.textContent).toContain('Gestor')
  })
  it('completo em cada lado quando são dois terminais, com trocar e fechar só no da direita', async () => {
    useStore.setState({ beside: 'c' })
    render(<App />)
    await waitFor(() => expect(headers()).toEqual({ above: 0, left: 1, right: 1 }))
    expect(document.querySelector('.split-bar')).toBeNull()
    expect([...document.querySelectorAll('.chat-header__project strong')].map((e) => e.textContent)).toEqual(['Loja', 'Blog'])
    const where = () => [...document.querySelectorAll('.split-tool')].map((e) => !!e.closest('.parallel-chat'))
    expect(where()).toEqual([true, true])
    fireEvent.click(document.querySelector('.split-tool')!)
    expect(where()).toEqual([false, false])
  })
})

describe('retomar uma aba parada', () => {
  it('abre no lado do clique, e ainda abre se a divisão se desfez na espera', async () => {
    const parada = sess('e', 1, { status: 'stopped', extraTab: true })
    let done!: () => void
    vi.mocked(fetch).mockImplementation(async (input) => String(input).includes('/revive') ? new Promise((ok) => { done = () => ok(json({ ...parada, status: 'idle' })) }) : json([]))
    const tabs = { 1: [{ tabId: 'a', name: 'Gestor', engine: 'claude' }, { tabId: 'e', name: 'Parada', engine: 'claude', extra: true }] as never }
    for (const splits of [true, false]) {
      useStore.setState({ tabs, sessions: all(a, parada, c), activeLocalId: 'a', view: 'chat', beside: 'c', besideFocused: false })
      render(<EngineTabs projectId={1} activeLocalId="a" />)
      fireEvent.click([...document.querySelectorAll<HTMLElement>('.engine-tab__main')].find((x) => x.textContent!.includes('Parada'))!)
      expect(done).toBeUndefined()
      fireEvent.click(within(document.body).getByRole('menuitem', { name: 'Retomar' }))
      await waitFor(() => expect(done).toBeTruthy())
      if (!splits) act(() => useStore.setState({ beside: undefined }))
      await act(async () => { done(); await new Promise((r) => setTimeout(r, 20)) })
      expect(shown()).toMatchObject({ left: 'e', right: splits ? 'c' : undefined })
      cleanup(); done = undefined as never
    }
  })
})

describe('Progresso e Navegador de cada lado', () => {
  it('abrir num lado não mexe no outro, e o pedido leva a aba certa', async () => {
    useStore.setState({ beside: 'b' })
    render(<App />)
    const left = await waitFor(() => { const e = document.querySelector<HTMLElement>('.chat-layout:not(.parallel-chat)'); expect(document.querySelector('.parallel-chat .progress-btn')).toBeTruthy(); return e! })
    const right = document.querySelector<HTMLElement>('.parallel-chat')!
    const open = () => [left, right].map((e) => e.querySelector<HTMLElement>('.right-column')?.dataset.view ?? null)
    expect(calls).toContain('GET /api/projects/1/progress?engine=claude&tabId=b')
    fireEvent.click(right.querySelector('.progress-btn')!)
    expect(open()).toEqual([null, 'progress'])
    expect(state().progressOpen).toBe(false)
    fireEvent.click(left.querySelector('.browser-btn')!)
    await waitFor(() => expect(open()).toEqual(['browser', 'progress']))
    expect(calls.filter((x) => x.startsWith('POST') && x.includes('/browser'))).toEqual(['POST /api/projects/1/terminals/claude/browser?tabId=a'])
    fireEvent.click(right.querySelector('.browser-btn')!)
    await waitFor(() => expect(open()).toEqual(['browser', 'browser']))
    expect(calls.filter((x) => x.startsWith('POST') && x.includes('/browser')).at(-1)).toBe('POST /api/projects/1/terminals/claude/browser?tabId=b')
  })
  it('o navegador que o agente abre aparece no lado do terminal dele', () => {
    openBeside('c', null)
    applyBrowserMessage({ type: 'browser_tab', projectId: 2, engine: 'codex', open: true, by: 'agent' })
    expect([state().progressOpen, state().besideColumn, columnOf('c').store.getState().view]).toEqual([false, true, 'browser'])
    applyBrowserMessage({ type: 'browser_tab', projectId: 2, engine: 'claude', open: true, by: 'agent' })
    expect([state().progressOpen, useColumnStore.getState().view]).toEqual([false, 'progress'])
  })
  it('só pergunta pela anotação do lado que muda; sair das duas pergunta por ambas', () => {
    const asked: string[] = []
    const free = [guardLeaving((go) => { asked.push('esquerda'); go?.(); return true }), guardLeaving((go) => { asked.push('direita'); go?.(); return true }, 1)]
    try {
      openBeside('b', null); asked.length = 0
      state().openSession('c')
      expect(asked).toEqual(['direita'])
      useStore.setState({ besideFocused: false }); asked.length = 0
      state().openSession('d')
      expect(asked).toEqual(['esquerda']); asked.length = 0
      state().openDashboard()
      expect(asked).toEqual(['esquerda', 'direita'])
      expect(shown()).toMatchObject({ view: 'dashboard', right: undefined })
      expect(held()).toBe(true)
    } finally { free.forEach((f) => f()) }
    expect(held()).toBe(false)
  })
})
