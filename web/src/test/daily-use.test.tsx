import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Sidebar } from '../components/Sidebar'
import { EngineTabs } from '../components/EngineTabs'
import { ChatInput } from '../components/ChatInput'
import { Dashboard } from '../components/Dashboard'
import { useSiteRequests } from '../browser/SiteRequests'
import { backToDecisions, openPanel, resetPlace, usePlace } from '../decisionFlow'
import { decisionRows } from '../decisionQueue'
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
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useStore.setState(initial, true) })

const linhas = (id: string) => screen.queryAllByTestId(id)
const nomes = (id: string) => linhas(id).map(r => r.querySelector('.working-strip__name')!.textContent)
const resumo = (id: 'waiting' | 'working') => screen.getByTestId('strip-' + id).querySelector<HTMLElement>('[aria-expanded]')!
const estreita = () => vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(max-width: 768px)', media: q }))

describe('os resumos do alto da lateral', () => {
  it('Precisa de mim lista a licença que vence antes, a outra e a pergunta; quem só terminou tem conta própria', () => {
    useStore.setState({ sessions: byId(sess('fim', 1, 'needs_attention'), sess('perg', 2, 'working', { pendingQuestion: pergunta }),
      sess('tarde', 3, 'working', { pendingPermissions: [licence(NOW + 9e5)] }), sess('cedo', 4, 'working', { pendingPermissions: [licence(NOW + 1e5)] }), sess('livre', 5, 'idle')) })
    render(<Sidebar />)
    expect(nomes('needs-row')).toEqual(['Delta', 'Gama', 'Beta'])
    expect(screen.getByRole('button', { name: 'Precisa de mim (3)' }).textContent).toBe('Precisa de mim3')
    expect(resumo('waiting').textContent).toBe('Aguardando você1')
    expect(nomes('waiting-row')).toEqual(['Alpha'])
  })

  it('um pedido pendente não conta como trabalho, mesmo com o turno aberto', () => {
    const sessions = byId(sess('a', 1, 'working'), sess('b', 2, 'working', { pendingPermissions: [licence(NOW + 1e5)] }), sess('c', 3, 'working', { pendingQuestion: pergunta }))
    expect(workingRows(sessions, {}, NOW).map(r => r.localId)).toEqual(['a'])
    expect(waitingRows(sessions, {}, NOW)).toEqual([])
  })

  it('Aguardando você são os que dizem isso no cartão, menos assentado e adiado', () => {
    const sessions = byId(...[1, 2, 3].map(n => sess('s' + n, n, 'needs_attention')), sess('s4', 4, 'in_terminal', { terminalActivity: 'waiting' }), sess('s5', 5, 'idle'))
    const item = { 1: triage(1, { settled: true }), 2: triage(2, { snoozedUntil: new Date(NOW + 1e6).toISOString() }) }
    expect(waitingRows(sessions, item, NOW).map(r => r.localId)).toEqual(['s3', 's4'])
  })

  it('a soma das linhas é o número do título: a mesma aba junta os pedidos iguais', () => {
    useStore.setState({ sessions: byId(sess('a', 1, 'needs_attention'), sess('b', 2, 'working', { pendingQuestion: pergunta })),
      decisions: { '1:codex': { waiting: ['um', 'dois', 'três', 'feito'], done: ['feito'] } } })
    render(<Sidebar />)
    expect(screen.getByRole('button', { name: 'Precisa de mim (4)' })).toBeTruthy()
    expect(linhas('needs-row').map(r => r.querySelector('.working-strip__state')!.textContent)).toEqual(['Pergunta', 'Pendência · 3'])
    // A pendência anotada pelo agente não tira o terminal dos que aguardam: eram quase todos.
    expect(nomes('waiting-row')).toEqual(['Alpha'])
  })

  it('a linha abre a aba que pediu, e diz qual é', () => {
    useStore.setState({ tabs, sessions: byId(sess('gestor', 1, 'working', { tabId: 'g' }), sess('executor', 1, 'working', { tabId: 'x', extraTab: true, pendingPermissions: [licence(NOW + 1e5)] })) })
    render(<Sidebar />)
    const row = screen.getByTestId('needs-row')
    expect(row.textContent).toBe('📁AlphaExecutorPermissão')
    expect(row.getAttribute('aria-label')).toBe('Alpha · Executor · Codex · Permissão')
    expect(linhas('working-row').map(r => r.textContent)).toEqual(['📁AlphaGestorTrabalhando'])
    fireEvent.click(row)
    expect(useStore.getState().activeLocalId).toBe('executor')
  })

  it('mostra cinco e guarda o resto num botão, que não aparece para esconder uma linha só', () => {
    const asking = (n: number) => byId(...Array.from({ length: n }, (_, i) => sess('s' + i, i + 1, 'working', { pendingQuestion: pergunta })))
    useStore.setState({ sessions: asking(7) })
    render(<Sidebar />)
    expect(linhas('needs-row')).toHaveLength(5)
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar mais 2' }))
    expect(linhas('needs-row')).toHaveLength(7)
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar menos' }))
    expect(linhas('needs-row')).toHaveLength(5)
    act(() => useStore.setState({ sessions: asking(6) }))
    expect(linhas('needs-row')).toHaveLength(6)
  })

  it('recolhe e expande, lembra a escolha e mantém o número à vista', () => {
    useStore.setState({ sessions: byId(sess('a', 1, 'working', { pendingQuestion: pergunta })) })
    const view = render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'Recolher · Precisa de mim' }))
    expect(linhas('needs-row')).toHaveLength(0)
    view.unmount()
    render(<Sidebar />)
    expect(linhas('needs-row')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Precisa de mim (1)' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Expandir · Precisa de mim' }))
    expect(linhas('needs-row')).toHaveLength(1)
  })

  it('Aguardando você fica acima de Trabalhando; cada um abre e fecha sozinho, e lembra', () => {
    useStore.setState({ sessions: byId(sess('a', 1, 'working'), sess('b', 2, 'needs_attention')) })
    const view = render(<Sidebar />), quantas = () => [linhas('waiting-row').length, linhas('working-row').length]
    expect(document.querySelector('.term-list > :first-child > :first-child')).toBe(screen.getByTestId('strip-waiting'))
    expect(screen.getByTestId('strip-waiting').nextElementSibling).toBe(screen.getByTestId('strip-working'))
    expect(quantas()).toEqual([1, 1])
    fireEvent.click(resumo('working'))
    expect(quantas()).toEqual([1, 0])
    fireEvent.click(resumo('waiting'))
    expect(quantas()).toEqual([0, 0])
    fireEvent.click(resumo('working'))
    view.unmount()
    render(<Sidebar />)
    expect(quantas()).toEqual([0, 1])
  })

  it('quem já tinha fechado Trabalhando continua com ele fechado', () => {
    localStorage.setItem('claudinei:strip', '')
    useStore.setState({ sessions: byId(sess('a', 1, 'working'), sess('b', 2, 'needs_attention')) })
    render(<Sidebar />)
    expect([linhas('waiting-row').length, linhas('working-row').length]).toEqual([1, 0])
  })

  it('no celular: três pendências à vista e os outros resumos fechados até o operador abrir', () => {
    estreita()
    useStore.setState({ sessions: byId(...[1, 2, 3, 4, 5].map(n => sess('s' + n, n, 'working', { pendingQuestion: pergunta })), sess('w', 6, 'working')) })
    render(<Sidebar />)
    expect([linhas('needs-row').length, linhas('working-row').length]).toEqual([3, 0])
    fireEvent.click(resumo('working'))
    expect(linhas('working-row')).toHaveLength(1)
  })

  it('o que não tem aba (site, orçamento, fluxo) entra na conta e leva ao painel', () => {
    useSiteRequests.setState([{ id: 'x', origin: 'https://exemplo.test', projectId: 1 }], true)
    useStore.setState({ authStatus: 'ready', sessions: byId(sess('a', 1, 'working', { pendingQuestion: pergunta })) })
    render(<Sidebar />)
    expect(screen.getByRole('button', { name: 'Precisa de mim (2)' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '+1 no painel' }))
    expect(useStore.getState().view).toBe('dashboard')
    act(() => useStore.setState({ view: 'chat', sessions: {} }))
    // Só ele: o título basta, sem linhas nem o que recolher.
    expect(screen.getByRole('button', { name: 'Precisa de mim (1)' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Recolher · / })).toBeNull()
    expect(screen.queryByRole('button', { name: '+1 no painel' })).toBeNull()
    act(() => useSiteRequests.setState([], true))
  })

  it('o pedido a um terminal que a pessoa não pode ver não diz o que é', () => {
    useStore.setState({ sessions: byId(sess('a', 1, 'idle')), terminalStates: { '1:codex': { projectId: 1, engine: 'codex', wakeRequests: [{ restricted: true, requests: [{ id: 1, kind: 'task', excerpt: 'segredo' }], engines: [] }] } } as never })
    render(<Sidebar />)
    expect(screen.getByTestId('needs-row').textContent).toBe('📁AlphaPendência')
  })

  it('no painel o computador não repete a lista; no celular a gaveta cobre o painel, então mostra', () => {
    useStore.setState({ view: 'dashboard', sessions: byId(sess('a', 1, 'working', { pendingQuestion: pergunta })) })
    const view = render(<Sidebar />)
    expect(screen.queryByRole('button', { name: 'Precisa de mim (1)' })).toBeNull()
    view.unmount()
    estreita()
    const closed = vi.fn()
    window.addEventListener('claudinei:open-result', closed)
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'Precisa de mim (1)' }))
    window.removeEventListener('claudinei:open-result', closed)
    expect(closed).toHaveBeenCalledTimes(1)
  })
})

describe('régua pelo teclado', () => {
  it('fixados, Trabalhando e a árvore recebem foco, dizem o que são e respondem às setas', () => {
    useStore.setState({ railMode: true, tabs, activeLocalId: 'gestor', triage: { 2: triage(2, { pinned: true }) },
      groups: [{ id: 9, name: 'Loja', icon: '🛍️', color: '#fff', sortOrder: -1 }] as never,
      projects: useStore.getState().projects.map(p => p.id === 3 ? { ...p, groupId: 9 } : p),
      sessions: byId(sess('gestor', 1, 'working', { tabId: 'g' }), sess('b', 2, 'idle')) })
    render(<Sidebar />)
    const rows = [...document.querySelectorAll<HTMLElement>('.rail-row')]
    expect(rows.slice(0, 5).map(r => r.getAttribute('aria-label'))).toEqual(['Beta · Codex · ociosa', 'Alpha · Gestor · Codex · trabalhando', 'Loja', 'Gama · sem sessão', 'Alpha · Gestor · Codex · trabalhando'])
    expect(rows.every(r => r.tabIndex === 0 && r.getAttribute('role') === 'button')).toBe(true)
    rows[0].focus()
    fireEvent.keyDown(rows[0], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[1])
    fireEvent.keyDown(rows[1], { key: 'Enter' })
    expect(useStore.getState().activeLocalId).toBe('gestor')
    expect(rows[4].getAttribute('aria-current')).toBe('page')
    expect(rows[2].getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(rows[2], { key: ' ' })
    expect(screen.getByRole('button', { name: 'Loja' }).getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: 'Gama · sem sessão' })).toBeNull()
  })
})

describe('painel: ir à conversa e voltar', () => {
  const asking = (n: number, q: string) => sess('s' + n, n, 'working', { pendingQuestion: { toolUseId: 'q' + n, questions: [{ question: q, header: 'H', multiSelect: false, options: [] }] } as unknown as SessionInfo['pendingQuestion'] })
  const row = (text: string) => [...document.querySelectorAll<HTMLElement>('.decision-row')].find(e => e.textContent!.includes(text))!
  const Tela = () => useStore(s => s.view) === 'dashboard' ? <Dashboard /> : null
  beforeEach(() => { resetPlace(); useStore.setState({ authStatus: 'ready', view: 'dashboard', sessions: byId(asking(1, 'Qual cor?'), asking(2, 'Qual prazo?'), asking(3, 'Qual preço?')) }) })

  it('volta com o foco na linha, a rolagem e o pedido que estava aberto', () => {
    render(<Tela />)
    const box = () => document.querySelector<HTMLElement>('.project-home')!
    fireEvent.click(within(row('Qual prazo?').closest('li')!).getByRole('button', { name: 'Responder aqui' }))
    box().scrollTop = 240
    fireEvent.click(row('Qual prazo?'))
    expect(useStore.getState().activeLocalId).toBe('s2')
    act(() => openPanel())
    expect(box().scrollTop).toBe(240)
    expect(document.activeElement).toBe(row('Qual prazo?'))
    expect(screen.getByTestId('question-panel')).toBeTruthy()
  })

  it('se o pedido já foi resolvido, o foco cai no que ocupou o lugar dele; sem nenhum, no título', () => {
    render(<Tela />)
    fireEvent.click(row('Qual prazo?'))
    act(() => useStore.setState({ sessions: byId(asking(1, 'Qual cor?'), asking(3, 'Qual preço?')) }))
    act(() => openPanel())
    expect(document.activeElement).toBe(row('Qual preço?'))
  })

  it('a visita comum ao painel não mexe no foco, e trocar de conta esquece o lugar', () => {
    render(<Tela />)
    expect(document.activeElement).toBe(document.body)
    fireEvent.click(row('Qual preço?'))
    act(() => useStore.setState({ me: { setupRequired: false, id: 2, username: 'outro', isAdmin: true } }))
    act(() => useStore.getState().openDashboard())
    expect(document.activeElement).toBe(document.body)
  })

  it('em Resolver e avançar, o foco é da próxima decisão, não da linha de onde se saiu', () => {
    useStore.setState({ decisions: { '4:codex': { waiting: ['Escolher o nome'], done: [], revision: 'r1' } }, sessions: byId(asking(1, 'Qual cor?'), asking(2, 'Qual prazo?'), sess('s4', 4, 'idle')) })
    render(<Tela />)
    fireEvent.click(screen.getByRole('button', { name: 'Resolver e avançar' }))
    expect(useStore.getState().activeLocalId).toBe('s4')
    const next = decisionRows(useStore.getState()).find(d => d.localId === 's2')!.id
    act(() => backToDecisions('next', next))
    expect(document.activeElement!.tagName).toBe('H3')
    expect(document.activeElement!.textContent).toContain('Beta')
  })

  it('depois de passar a outra conversa, voltar já não é voltar ao painel', () => {
    render(<Tela />)
    fireEvent.click(row('Qual prazo?'))
    expect(usePlace.getState().from).toBe('s2')
    act(() => useStore.getState().openSession('s1'))
    expect(usePlace.getState().from).toBeUndefined()
  })

  it('separa o que trava do que pode esperar, com a aba e o prazo da licença', () => {
    useStore.setState({ tabs, sessions: byId(sess('executor', 1, 'working', { tabId: 'x', extraTab: true, pendingPermissions: [licence(NOW + 1e5)] }), sess('b', 2, 'idle')),
      decisions: { '2:codex': { waiting: ['Escolher o nome'], done: [] } } })
    render(<Dashboard />)
    const parts = [...document.querySelectorAll('.decisions__part')]
    expect(parts.map(p => p.querySelector('h3')!.textContent)).toEqual(['Parados até você responder', 'Não travam o trabalho'])
    expect(parts[0].textContent).toContain('Executor · Codex')
    expect(parts[0].textContent).toContain(new Date(NOW + 1e5).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }))
    expect(parts[1].textContent).toContain('Escolher o nome')
  })

  it('cada projeto mostra as abas vivas na ordem delas, e o clique abre a aba', () => {
    useStore.setState({ tabs, sessions: byId(sess('rev', 1, 'idle', { engine: 'claude', tabId: 'r' }), sess('executor', 1, 'working', { tabId: 'x', extraTab: true }), sess('gestor', 1, 'idle', { tabId: 'g' }), sess('b', 2, 'needs_attention')) })
    render(<Dashboard />)
    const card = screen.getByRole('button', { name: 'Alpha' }).closest<HTMLElement>('.project-card')!
    const chips = [...card.querySelectorAll<HTMLElement>('.project-card__tab')]
    expect(chips.map(c => c.textContent)).toEqual(['GestorLivre', 'ExecutorTrabalhando', 'Livre'])
    expect(document.querySelectorAll('.project-card__tab--waiting')).toHaveLength(1)
    fireEvent.click(chips[1])
    expect(useStore.getState().activeLocalId).toBe('executor')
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
  it('a aba que espera fica marcada, e a lista só tem botão com abas fora da faixa', async () => {
    abrir()
    // Com todas à vista, criar é o único botão: ☰ e + abriam caminho para a mesma coisa.
    expect([...document.querySelectorAll('.engine-bar > button')].map(b => b.getAttribute('aria-label'))).toEqual(['Criar aba'])
    cleanup()
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(500)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100)
    abrir()
    const marked = [...document.querySelectorAll('.engine-tab--waiting')]
    expect(marked.map(x => x.querySelector('.engine-tab__label')!.textContent)).toEqual(['Executor'])
    const list = screen.getByRole('button', { name: 'Todas as abas · Mostrar mais 3 · 1 esperando você' })
    expect(list.className).toContain('engine-tabs__edge--waiting')
    fireEvent.click(list)
    expect(within(await screen.findByRole('dialog')).getAllByText(/Codex|Claude/).length).toBeGreaterThan(2)
    act(() => useStore.setState({ sessions: byId(sess('gestor', 1, 'working', { tabId: 'g' }), sess('executor', 1, 'idle', { tabId: 'x', extraTab: true })) }))
    expect(screen.getByRole('button', { name: 'Todas as abas · Mostrar mais 3' })).toBeTruthy()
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
