import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Sidebar } from '../components/Sidebar'
import { EngineTabs } from '../components/EngineTabs'
import { ChatInput } from '../components/ChatInput'
import { waitingRows, workingRows } from '../triageSections'
import { useStore } from '../store'
import type { SessionInfo, TriageItem } from '../types'

const initial = useStore.getState()
const NOW = Date.parse('2027-01-04T12:00:00Z')
const licence = (expiresAt: number) => ({ requestId: 'r' + expiresAt, toolUseId: 't', toolName: 'shell', input: {}, rules: [], createdAt: NOW, expiresAt })
const pergunta = { toolUseId: 'q', questions: [{ question: 'Qual?', header: 'H', multiSelect: false, options: [] }] } as unknown as SessionInfo['pendingQuestion']
const sess = (localId: string, projectId: number, status: SessionInfo['status'], more: Partial<SessionInfo> = {}): SessionInfo =>
  ({ localId, projectId, status, engine: 'codex', engineSessionId: 'e-' + localId, updatedAt: '2027-01-04T11:00:00Z', ...more })
const byId = (...list: SessionInfo[]) => Object.fromEntries(list.map(s => [s.localId, s]))
const triage = (projectId: number, more: Partial<TriageItem>): TriageItem => ({ projectId, pinned: false, settled: false, snoozedUntil: null, ...more })
const names = ['', 'Alpha', 'Beta', 'Gama', 'Delta', 'Eps', 'Zeta', 'Eta']
const tabs = { 1: [
  { tabId: 'g', engine: 'codex', name: 'Gestor', extra: false }, { tabId: 'x', engine: 'codex', name: 'Executor', extra: true },
  { tabId: 'r', engine: 'claude', name: 'claude', extra: false },
] }
const engines = [
  { id: 'codex', label: 'Codex', icon: 'openai', models: [], efforts: [], permissions: [], slashSource: 'none', slashCommands: [], midTurnInput: true },
  { id: 'claude', label: 'Claude Code', icon: 'claude', models: [], efforts: [], permissions: [], slashSource: 'none', slashCommands: [], midTurnInput: true },
] as never

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }))
  useStore.setState({ ...initial, engines, enginesLoaded: true, me: { setupRequired: false, id: 1, username: 'u', isAdmin: true }, view: 'chat',
    projects: names.slice(1).map((name, i) => ({ id: i + 1, name, path: '/p' + i, color: '#fff', icon: '📁', sortOrder: i, engines: ['codex', 'claude'] })) }, true)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); useStore.setState(initial, true) })

describe('quem espera você', () => {
  it('primeiro quem está travado: a licença que vence antes, a outra, a pergunta; depois quem só terminou', () => {
    const sessions = byId(sess('fim', 1, 'needs_attention'), sess('perg', 2, 'working', { pendingQuestion: pergunta }),
      sess('tarde', 3, 'working', { pendingPermissions: [licence(NOW + 9e5)] }), sess('cedo', 4, 'working', { pendingPermissions: [licence(NOW + 1e5)] }),
      sess('livre', 5, 'idle'))
    expect(waitingRows(sessions, {}, NOW).map(r => [r.localId, r.blocked])).toEqual([['cedo', true], ['tarde', true], ['perg', true], ['fim', false]])
  })

  it('um pedido pendente não conta como trabalho, mesmo com o turno aberto', () => {
    const sessions = byId(sess('a', 1, 'working'), sess('b', 2, 'working', { pendingPermissions: [licence(NOW + 1e5)] }), sess('c', 3, 'working', { pendingQuestion: pergunta }))
    expect(workingRows(sessions, {}, NOW).map(r => r.localId)).toEqual(['a'])
  })

  it('assentado e adiado só aparecem se o agente estiver travado', () => {
    const sessions = byId(sess('a', 1, 'needs_attention'), sess('b', 2, 'needs_attention'), sess('c', 3, 'working', { pendingQuestion: pergunta }))
    const item = { 1: triage(1, { settled: true }), 2: triage(2, { snoozedUntil: new Date(NOW + 1e6).toISOString() }), 3: triage(3, { settled: true }) }
    expect(waitingRows(sessions, item, NOW).map(r => r.localId)).toEqual(['c'])
  })

  it('a linha abre a aba que pediu, e diz qual é', () => {
    useStore.setState({ tabs, sessions: byId(sess('gestor', 1, 'working', { tabId: 'g' }), sess('executor', 1, 'working', { tabId: 'x', extraTab: true, pendingPermissions: [licence(NOW + 1e5)] })) })
    render(<Sidebar />)
    const row = screen.getByTestId('waiting-row')
    expect(row.textContent).toBe('📁AlphaExecutorPermissão')
    expect(row.getAttribute('aria-label')).toBe('Alpha · Executor · Codex · pedindo licença')
    expect(screen.getAllByTestId('working-row').map(r => r.textContent)).toEqual(['📁AlphaGestorTrabalhando'])
    fireEvent.click(row)
    expect(useStore.getState().activeLocalId).toBe('executor')
  })

  it('tem um título só: o botão Precisa de mim, ou o próprio quando não há decisão', () => {
    useStore.setState({ sessions: byId(sess('a', 1, 'needs_attention')) })
    render(<Sidebar />)
    const strip = screen.getByTestId('waiting-strip')
    expect(within(strip).getByText('Esperando você')).toBeTruthy()
    act(() => useStore.setState({ sessions: byId(sess('a', 1, 'working', { pendingQuestion: pergunta })) }))
    expect(screen.getByRole('button', { name: 'Precisa de mim (1)' })).toBeTruthy()
    expect(within(strip).queryByText('Esperando você')).toBeNull()
  })

  it('mostra cinco e guarda o resto num botão', () => {
    useStore.setState({ sessions: byId(...[1, 2, 3, 4, 5, 6, 7].map(n => sess('s' + n, n, 'needs_attention'))) })
    render(<Sidebar />)
    expect(screen.getAllByTestId('waiting-row')).toHaveLength(5)
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar mais 2' }))
    expect(screen.getAllByTestId('waiting-row')).toHaveLength(7)
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar menos' }))
    expect(screen.getAllByTestId('waiting-row')).toHaveLength(5)
  })
})

describe('lateral pelo teclado', () => {
  const nome = (n: string) => document.querySelector<HTMLElement>(`.term-card__name[title="${n}"]`)!
  it('Enter e Espaço abrem o terminal uma vez; as setas andam pelos nomes', () => {
    const open = vi.fn()
    useStore.setState({ openSession: open, sessions: byId(sess('a', 1, 'idle'), sess('b', 2, 'idle')) })
    render(<Sidebar />)
    expect(nome('Alpha').getAttribute('role')).toBe('button')
    nome('Alpha').focus()
    fireEvent.keyDown(nome('Alpha'), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(nome('Beta'))
    fireEvent.keyDown(nome('Beta'), { key: 'Enter' })
    expect(open.mock.calls).toEqual([['b']])
    fireEvent.keyDown(nome('Beta'), { key: 'Enter', repeat: true })
    expect(open).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(nome('Beta'), { key: 'ArrowUp' })
    fireEvent.keyDown(nome('Alpha'), { key: ' ' })
    expect(open).toHaveBeenLastCalledWith('a')
  })

  it('o aberto é anunciado, e o contador de não lidas não se repete no grupo aberto', () => {
    useStore.setState({ activeLocalId: 'a', sessions: byId(sess('a', 1, 'idle'), sess('b', 2, 'idle')), unread: { b: 3 },
      groups: [{ id: 9, name: 'Loja', icon: '🛍️', color: '#fff', sortOrder: 0 }] as never,
      projects: useStore.getState().projects.map(p => p.id === 2 ? { ...p, groupId: 9 } : p) })
    render(<Sidebar />)
    expect(nome('Alpha').getAttribute('aria-current')).toBe('page')
    expect(document.querySelectorAll('.sidebar .badge')).toHaveLength(1)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Loja' }), { key: 'Enter' })
    expect(nome('Beta')).toBeNull()
    expect(document.querySelectorAll('.term-group__header .badge')).toHaveLength(1)
  })

  it('o cartão aberto é o mesmo em qualquer aba do terminal', () => {
    useStore.setState({ tabs, activeLocalId: 'rev', sessions: byId(sess('executor', 1, 'working', { tabId: 'x', extraTab: true }), sess('rev', 1, 'idle', { engine: 'claude', tabId: 'r' })) })
    render(<Sidebar />)
    expect(nome('Alpha').closest('.term-card')!.classList.contains('active')).toBe(true)
    expect(nome('Beta').closest('.term-card')!.classList.contains('active')).toBe(false)
  })

  it('o menu do cartão também recolhe e expande', () => {
    useStore.setState({ sessions: byId(sess('a', 1, 'idle')) })
    render(<Sidebar />)
    const card = nome('Alpha').closest<HTMLElement>('.term-card')!
    fireEvent.click(within(card).getByTitle('Opções'))
    fireEvent.click(screen.getByRole('button', { name: 'Recolher' }))
    expect(card.classList.contains('collapsed')).toBe(true)
  })
})

describe('abas do mesmo motor', () => {
  const abrir = () => {
    useStore.setState({ tabs, extraTabs: true, activeLocalId: 'gestor', sessions: byId(sess('gestor', 1, 'working', { tabId: 'g' }),
      sess('executor', 1, 'working', { tabId: 'x', extraTab: true, pendingPermissions: [licence(NOW + 1e5)] }), sess('rev', 1, 'idle', { engine: 'claude', tabId: 'r' })) })
    render(<EngineTabs projectId={1} activeLocalId="gestor" />)
  }
  it('a aba que espera fica marcada, e a lista diz quantas são', () => {
    abrir()
    const marked = [...document.querySelectorAll('.engine-tab--waiting')]
    expect(marked.map(x => x.querySelector('.engine-tab__label')!.textContent)).toEqual(['Executor'])
    const list = screen.getByRole('button', { name: 'Todas as abas · 1 esperando você' })
    expect(list.querySelector('.engine-tabs__waiting')!.textContent).toBe('1')
    act(() => useStore.setState({ sessions: byId(sess('gestor', 1, 'working', { tabId: 'g' }), sess('executor', 1, 'idle', { tabId: 'x', extraTab: true })) }))
    expect(screen.getByRole('button', { name: 'Todas as abas' })).toBeTruthy()
  })
  it('as setas trocam o foco entre as abas sem abrir outra conversa', () => {
    abrir()
    const [a, b] = screen.getAllByRole('tab')
    a.focus()
    fireEvent.keyDown(a, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(b)
    expect(useStore.getState().activeLocalId).toBe('gestor')
  })
  it('o + abre direto a criação; a lista continua no ☰', async () => {
    abrir()
    fireEvent.click(screen.getByRole('button', { name: 'Criar aba' }))
    expect((await screen.findByRole('dialog')).getAttribute('aria-label')).toBe('Criar aba')
    expect(screen.getByLabelText('Nome da aba')).toBeTruthy()
  })
})

describe('para onde vai a próxima mensagem', () => {
  const campo = (more: Partial<SessionInfo>) => {
    useStore.setState({ tabs, sessions: byId(sess('executor', 1, 'idle', { tabId: 'x', extraTab: true, ...more })) })
    return render(<ChatInput localId="executor" disabled={false} />)
  }
  const destino = () => screen.getByTestId('compose-to').textContent
  it('livre: o nome da aba, na linha e no campo', () => {
    campo({})
    expect(destino()).toBe('ParaExecutor')
    expect(screen.getByTestId('compose-to').title).toBe('Próxima mensagem: Alpha · Executor · Codex')
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).placeholder).toBe('Mensagem para Executor…')
  })
  it('a aba sem nome próprio mostra o motor', () => {
    useStore.setState({ tabs, sessions: byId(sess('rev', 1, 'idle', { engine: 'claude', tabId: 'r' })) })
    render(<ChatInput localId="rev" disabled={false} />)
    expect(destino()).toBe('ParaClaude Code')
  })
  it('trabalhando: fila; com pedido pendente: turno atual; `!`: comando na pasta', () => {
    const view = campo({ status: 'working' })
    expect(destino()).toBe('ParaExecutorentra na fila')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'um texto longo' } })
    expect(destino()).toBe('ParaExecutorentra na fila')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '!ls' } })
    expect(destino()).toBe('roda na pasta do projeto')
    view.unmount()
    localStorage.clear()
    campo({ status: 'working', pendingQuestion: pergunta })
    expect(destino()).toBe('ParaExecutorentra no turno atual')
  })
})
