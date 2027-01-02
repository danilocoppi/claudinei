import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, within } from '@testing-library/react'
import { Sidebar, sidebarSessions } from '../components/Sidebar'
import { useStore } from '../store'
import type { EngineMeta, SessionInfo } from '../types'

const sess = (localId: string, projectId: number, status: SessionInfo['status'], engine = 'claude'): SessionInfo =>
  ({ localId, projectId, status, engineSessionId: 'c', updatedAt: 'x', engine })

const CLAUDE: EngineMeta = {
  id: 'claude', label: 'Claude Code', icon: 'claude',
  models: ['', 'fable', 'opus', 'sonnet', 'haiku'], efforts: ['auto', 'low', 'medium', 'high', 'xhigh', 'max', 'ultracode'],
  permissions: ['bypassPermissions', 'default', 'auto', 'acceptEdits', 'plan'], slashSource: 'protocol', slashCommands: [],
}
const CODEX: EngineMeta = {
  id: 'codex', label: 'Codex', icon: 'openai',
  models: ['', 'gpt-5.6-sol'], efforts: ['low', 'medium', 'high', 'xhigh'], permissions: [],
  slashSource: 'curated', slashCommands: ['model', 'approvals', 'init', 'compact', 'review', 'diff', 'mcp', 'undo'],
}

// A janela do terminal só é buscada quando abre. Com a máquina cheia, essa primeira busca sozinha passa
// de 1 s, o prazo de um `findBy`. A abertura continua sob demanda, com o módulo já lido.
beforeAll(async () => { await import('../components/NewProjectModal') })

beforeEach(() => {
  useStore.setState({
    projects: [
      // Alpha lista os dois motores: o menu de Reviver oferece Claude e Codex.
      { id: 1, name: 'Alpha', path: '/tmp/a', color: '#ff0000', icon: '🅰️', engines: ['claude', 'codex'] },
      { id: 2, name: 'Beta', path: '/tmp/b', color: '#00ff00', icon: '🅱️' },
    ],
    sessions: { s1: sess('s1', 1, 'stopped') },
    chat: {}, unread: {}, streaming: {}, historyLoadedFor: {},
    view: 'dashboard', activeLocalId: undefined,
    engines: [CLAUDE, CODEX],
    groups: [],
    // Um teste que liga a régua e falha antes de desligá-la não contamina os seguintes.
    railMode: false,
  })
  localStorage.removeItem('claudinei:collapsedGroups')
  localStorage.removeItem('claudinei:collapsedCards')
})
afterEach(() => cleanup())

describe('Sidebar Terminais', () => {
  it('lista TODOS os projetos (com e sem sessão) e o card de interação', () => {
    render(<Sidebar />)
    expect(screen.getByText('Alpha')).toBeTruthy()
    expect(screen.getByText('Beta')).toBeTruthy()
    expect(screen.getByText(/Interação entre terminais/i)).toBeTruthy()
    expect(screen.getByText('Mural')).toBeTruthy()
    expect(screen.getByText('Tarefas')).toBeTruthy()
    expect(screen.getByText('Terminais')).toBeTruthy()
  })

  it('sessão stopped mostra Reviver, que abre o seletor de engine em vez de reviver direto', () => {
    render(<Sidebar />)
    fireEvent.click(screen.getByTitle('Reviver'))
    // não chama /revive sozinho — pergunta qual engine antes
    expect(screen.getByText('Claude Code')).toBeTruthy()
    expect(screen.getByText('Codex')).toBeTruthy()
  })

  it('escolher a engine no seletor de Reviver chama POST /revive (ou start) daquela engine e abre a sessão', async () => {
    // resposta nova a cada chamada: o body de Response só pode ser lido uma vez, e o
    // UsageCard da sidebar também chama fetch (usage) — uma instância compartilhada
    // quebraria a segunda leitura.
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u === '/api/sessions/s1/revive') {
        return new Response(JSON.stringify({ localId: 's1', projectId: 1, status: 'starting', engineSessionId: null, updatedAt: 'x', engine: 'claude' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    render(<Sidebar />)
    fireEvent.click(screen.getByTitle('Reviver'))
    fireEvent.click(screen.getByText('Claude Code'))
    await vi.waitFor(() =>
      expect(spy).toHaveBeenCalledWith('/api/sessions/s1/revive', expect.objectContaining({ method: 'POST' })))
    await vi.waitFor(() => expect(useStore.getState().activeLocalId).toBe('s1'))
    spy.mockRestore()
  })

  it('projeto sem sessão mostra Iniciar (abre o StartSessionModal)', () => {
    render(<Sidebar />)
    fireEvent.click(screen.getByTitle('Iniciar sessão'))
    expect(screen.getByText(/Nova sessão/)).toBeTruthy()
  })

  it('ⓘ ao lado de Interação abre o modal do Board & Tasks e fecha no botão', () => {
    render(<Sidebar />)
    fireEvent.click(screen.getByLabelText('Board & Tasks — colaboração entre agentes'))
    expect(screen.getByText(/quadro de avisos/)).toBeTruthy()          // seção Board
    expect(screen.getByText(/delegação com fila/)).toBeTruthy()        // seção Tasks
    expect(screen.getByText(/dispatch_task\(project, task\)/)).toBeTruthy() // ferramenta citada
    fireEvent.click(screen.getByText('OK'))
    expect(screen.queryByText(/quadro de avisos/)).toBeNull()
  })

  it('⚙ abre o menu de opções; Editar abre o modal em modo edição', async () => {
    render(<Sidebar />)
    fireEvent.click(screen.getAllByTitle('Opções')[0])
    fireEvent.click(screen.getByText('Editar'))
    expect(await screen.findByText('Editar terminal')).toBeTruthy()
  })

  it('⚙ → Excluir abre a confirmação de exclusão', () => {
    render(<Sidebar />)
    fireEvent.click(screen.getAllByTitle('Opções')[0])
    fireEvent.click(screen.getByText('Excluir')) // item do menu
    // o ConfirmDialog mostra o botão de confirmar "Excluir <nome>"
    expect(screen.getByText(/Excluir Alpha\?/)).toBeTruthy()
  })

  it('"+ Terminal" abre o modal de criação', async () => {
    render(<Sidebar />)
    fireEvent.click(screen.getByTitle('+ Terminal'))
    expect(await screen.findByText('Novo projeto')).toBeTruthy()
  })

  it('drop de card em card persiste a nova ordem via PUT /api/sidebar-order', async () => {
    const reordered = [
      { id: 2, name: 'Beta', path: '/tmp/b', color: '#00ff00', icon: '🅱️', groupId: null, sortOrder: 0 },
      { id: 1, name: 'Alpha', path: '/tmp/a', color: '#ff0000', icon: '🅰️', groupId: null, sortOrder: 1 },
    ]
    const bodies: any[] = []
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (init?.method === 'PUT' && String(url).includes('/api/sidebar-order')) {
        bodies.push(JSON.parse(String(init.body)))
        return new Response(JSON.stringify({ projects: reordered, groups: [], sectors: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    render(<Sidebar />)
    const cards = screen.getAllByTestId('term-card')
    fireEvent.dragStart(cards[0])   // Alpha…
    fireEvent.dragOver(cards[1])
    fireEvent.drop(cards[1])        // …solto sobre Beta (vizinho de baixo) → troca
    await vi.waitFor(() => expect(bodies.length).toBe(1))
    expect(bodies[0].entries).toEqual([{ kind: 'project', id: 2 }, { kind: 'project', id: 1 }])
    await vi.waitFor(() => expect(useStore.getState().projects.map((p) => p.id)).toEqual([2, 1]))
    spy.mockRestore()
  })

  it('sessão viva vence uma stopped mais "recente" na escolha do card (tie-break por vida)', () => {
    useStore.setState({
      sessions: {
        old: { ...sess('old', 1, 'stopped'), updatedAt: '2026-07-10 20:00:00' },
        nova: { ...sess('nova', 1, 'working'), updatedAt: '' }, // chegou via session_status, sem updatedAt
      },
    })
    render(<Sidebar />)
    // card mostra a viva (a faixa Trabalhando também diz "trabalhando", por isso o escopo)
    const card = screen.getAllByTestId('term-card').find((c) => c.querySelector('.term-card__name')?.textContent === 'Alpha')!
    expect(within(card).getByText('trabalhando')).toBeTruthy()
    expect(screen.queryByTitle('Reviver')).toBeNull() // não oferece Reviver
  })

  describe('badge de engine no term-card (SP-C Task 4)', () => {
    it('mostra o ícone da engine da sessão — distingue 1 Claude + 1 Codex em projetos diferentes', () => {
      useStore.setState({
        sessions: {
          s1: sess('s1', 1, 'idle', 'claude'),
          s2: sess('s2', 2, 'idle', 'codex'),
        },
      })
      render(<Sidebar />)
      const cards = screen.getAllByTestId('term-card')
      const alphaCard = cards.find((c) => c.textContent?.includes('Alpha'))!
      const betaCard = cards.find((c) => c.textContent?.includes('Beta'))!
      // Claude e Codex são logomarks SVG (tokens 'claude'/'openai'), não glyphs de
      // texto — o que distingue um do outro no badge é o title com o label da engine.
      expect(alphaCard.querySelector('.engine-badge svg')).toBeTruthy()
      expect(betaCard.querySelector('.engine-badge svg')).toBeTruthy()
      expect(alphaCard.querySelector('.engine-badge')?.getAttribute('title')).toBe('Claude Code')
      expect(betaCard.querySelector('.engine-badge')?.getAttribute('title')).toBe('Codex')
    })

    it('sem sessão, o card não mostra badge de engine', () => {
      useStore.setState({ sessions: {} })
      render(<Sidebar />)
      for (const card of screen.getAllByTestId('term-card')) {
        expect(card.querySelector('.engine-badge')).toBeNull()
      }
    })
  })

  describe('gate de admin (isAdmin)', () => {
    const usageResponse = () =>
      new Response(JSON.stringify({ limits: [{ kind: 'session', group: 'session', label: null, percent: 10, severity: 'ok', resetsAt: '2026-07-20T00:00:00Z' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })

    it('não-admin: sem "+ Terminal", sem UsageCard e sem ⚙ nos cards', async () => {
      const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => usageResponse())
      useStore.setState({ me: { setupRequired: false, id: 1, username: 'u', isAdmin: false } })
      const { container } = render(<Sidebar />)
      expect(screen.queryByTitle('+ Terminal')).toBeNull()
      expect(container.querySelector('.usage-card')).toBeNull()
      expect(container.querySelectorAll('.term-card__gear').length).toBe(0)
      // dá tempo pro efeito do UsageCard rodar (não deveria nem montar) sem deixar a asserção falsa-positiva
      await new Promise((r) => setTimeout(r, 0))
      expect(container.querySelector('.usage-card')).toBeNull()
      spy.mockRestore()
    })

    it('admin: mostra "+ Terminal", UsageCard e ⚙ nos cards', async () => {
      const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => usageResponse())
      useStore.setState({ me: { setupRequired: false, id: 1, username: 'u', isAdmin: true } })
      const { container } = render(<Sidebar />)
      expect(screen.getByTitle('+ Terminal')).toBeTruthy()
      await vi.waitFor(() => expect(container.querySelector('.usage-card')).toBeTruthy())
      expect(container.querySelectorAll('.term-card__gear').length).toBeGreaterThan(0)
      spy.mockRestore()
    })
  })
})

describe('grupos de terminais', () => {
  const jsonResponse = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

  const setupGrouped = () => {
    useStore.setState({
      projects: [
        { id: 1, name: 'X Front', path: '/tmp/a', color: '#ff0000', icon: '🅰️', groupId: 10 },
        { id: 2, name: 'X Back', path: '/tmp/b', color: '#00ff00', icon: '🅱️', groupId: 10 },
        { id: 3, name: 'Solto', path: '/tmp/c', color: '#0000ff', icon: '📁', groupId: null },
      ],
      groups: [{ id: 10, name: 'Projeto X' }],
    })
  }

  it('renderiza o grupo com nome + contagem, filhos dentro e o solto fora', () => {
    setupGrouped()
    render(<Sidebar />)
    const group = screen.getByTestId('term-group')
    expect(group.textContent).toContain('Projeto X')
    expect(group.querySelector('.term-group__count')?.textContent).toBe('2')
    // filhos dentro do corpo do grupo
    const body = group.querySelector('.term-group__body')!
    expect(body.textContent).toContain('X Front')
    expect(body.textContent).toContain('X Back')
    // o solto fica fora do grupo
    expect(group.textContent).not.toContain('Solto')
    expect(screen.getByText('Solto')).toBeTruthy()
  })

  it('clicar no cabeçalho colapsa (some os filhos, mostra os dots) e persiste no localStorage', () => {
    setupGrouped()
    render(<Sidebar />)
    fireEvent.click(screen.getByText('Projeto X'))
    const group = screen.getByTestId('term-group')
    expect(group.querySelector('.term-group__body')).toBeNull()
    expect(group.querySelectorAll('.term-group__dots .status-dot').length).toBe(2)
    expect(JSON.parse(localStorage.getItem('claudinei:collapsedGroups')!)).toEqual([10])
    // reabrir
    fireEvent.click(screen.getByText('Projeto X'))
    expect(screen.getByTestId('term-group').querySelector('.term-group__body')).toBeTruthy()
  })

  it('arrastar um card e soltar no grupo persiste a estrutura via PUT /api/sidebar-order', async () => {
    setupGrouped()
    const bodies: any[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      if (init?.method === 'PUT' && String(url).includes('/api/sidebar-order')) {
        bodies.push(JSON.parse(String(init.body)))
        return Promise.resolve(jsonResponse({ projects: [], groups: [], sectors: [] }))
      }
      return Promise.resolve(jsonResponse([]))
    })
    render(<Sidebar />)
    const cards = screen.getAllByTestId('term-card')
    const solto = cards.find((c) => c.textContent?.includes('Solto'))!
    fireEvent.dragStart(solto)
    const group = screen.getByTestId('term-group')
    fireEvent.dragOver(group)
    fireEvent.drop(group)
    await vi.waitFor(() => expect(bodies.length).toBe(1))
    // o Solto (id 3) entrou como ÚLTIMO filho do grupo 10
    const g = bodies[0].entries.find((e: any) => e.kind === 'group' && e.id === 10)
    expect(g.children).toEqual([1, 2, 3])
  })

  it('arrastar o GRUPO e soltar no terminal vizinho de baixo TROCA de lugar', async () => {
    setupGrouped()
    const bodies: any[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      if (init?.method === 'PUT' && String(url).includes('/api/sidebar-order')) {
        bodies.push(JSON.parse(String(init.body)))
        return Promise.resolve(jsonResponse({ projects: [], groups: [], sectors: [] }))
      }
      return Promise.resolve(jsonResponse([]))
    })
    render(<Sidebar />)
    const header = screen.getByTestId('term-group').querySelector('.term-group__header')!
    fireEvent.dragStart(header)
    const cards = screen.getAllByTestId('term-card')
    const solto = cards.find((c) => c.textContent?.includes('Solto'))!
    fireEvent.dragOver(solto)
    fireEvent.drop(solto)
    await vi.waitFor(() => expect(bodies.length).toBe(1))
    // o grupo (que estava ACIMA) desce pra depois do Solto; filhos preservados
    expect(bodies[0].entries.map((e: any) => e.kind)).toEqual(['project', 'group'])
    expect(bodies[0].entries[0].id).toBe(3)
    expect(bodies[0].entries[1].children).toEqual([1, 2])
  })

  it('grupos e soltos intercalam pela ordem unificada (sortOrder)', () => {
    useStore.setState({
      projects: [
        { id: 1, name: 'Primeiro', path: '/tmp/a', color: '#f00', icon: '🅰️', groupId: null, sortOrder: 0 },
        { id: 2, name: 'Filho', path: '/tmp/b', color: '#0f0', icon: '🅱️', groupId: 10, sortOrder: 2 },
        { id: 3, name: 'Ultimo', path: '/tmp/c', color: '#00f', icon: '📁', groupId: null, sortOrder: 5 },
      ],
      groups: [{ id: 10, name: 'No Meio', sortOrder: 1 }],
    })
    render(<Sidebar />)
    const list = document.querySelector('.term-list')!
    const names = Array.from(list.querySelectorAll('[data-testid="term-card"], [data-testid="term-group"]'))
      .map((el) => (el.getAttribute('data-testid') === 'term-group' ? 'GRUPO' : el.textContent?.match(/Primeiro|Ultimo/)?.[0]))
      .filter((x) => x !== undefined)
    // o grupo (sortOrder 1) fica ENTRE Primeiro (0) e Ultimo (5); o Filho está dentro dele
    expect(names.slice(0, 3)).toEqual(['Primeiro', 'GRUPO', 'Ultimo'])
  })

  it('menu ⚙ do card tem a seção Grupo (lista + Sem grupo + input de novo grupo)', () => {
    setupGrouped()
    render(<Sidebar />)
    const cards = screen.getAllByTestId('term-card')
    const front = cards.find((c) => c.textContent?.includes('X Front'))!
    fireEvent.click(front.querySelector('.term-card__gear')!)
    expect(screen.getByText('Grupo')).toBeTruthy()
    expect(screen.getAllByText('Projeto X').length).toBeGreaterThan(0) // opção no menu
    expect(screen.getByText('Sem grupo')).toBeTruthy() // X Front está num grupo → pode sair
    expect(screen.getByPlaceholderText('Nome do novo grupo…')).toBeTruthy()
  })

  it('grupo vazio aparece pra admin como alvo de drop (com dica)', () => {
    useStore.setState({
      projects: [{ id: 3, name: 'Solto', path: '/tmp/c', color: '#00f', icon: '📁', groupId: null }],
      groups: [{ id: 11, name: 'Vazio' }],
    })
    render(<Sidebar />)
    expect(screen.getByText('Vazio')).toBeTruthy()
    expect(screen.getByText('arraste terminais para cá')).toBeTruthy()
  })
})

describe('status agregado do projeto (multi-engine)', () => {
  it('Claude idle + Codex working → o card mostra TRABALHANDO (com o badge da engine ativa)', () => {
    useStore.setState({
      projects: [{ id: 1, name: 'Alpha', path: '/tmp/a', color: '#f00', icon: '🅰️' }],
      sessions: {
        s1: sess('s1', 1, 'idle', 'claude'),
        s2: sess('s2', 1, 'working', 'codex'),
      },
    })
    render(<Sidebar />)
    const card = screen.getByTestId('term-card')
    expect(card.textContent).toContain('trabalhando')
    expect(card.textContent).not.toContain('ociosa')
  })

  it('needs_attention vence working (o que espera você é o mais urgente)', () => {
    useStore.setState({
      projects: [{ id: 1, name: 'Alpha', path: '/tmp/a', color: '#f00', icon: '🅰️' }],
      sessions: {
        s1: sess('s1', 1, 'working', 'claude'),
        s2: sess('s2', 1, 'needs_attention', 'codex'),
      },
    })
    render(<Sidebar />)
    expect(screen.getByTestId('term-card').textContent).toContain('aguardando você')
  })

  it('badge soma os não-lidos de TODAS as engines do projeto', () => {
    useStore.setState({
      projects: [{ id: 1, name: 'Alpha', path: '/tmp/a', color: '#f00', icon: '🅰️' }],
      sessions: {
        s1: sess('s1', 1, 'idle', 'claude'),
        s2: sess('s2', 1, 'working', 'codex'),
      },
      unread: { s1: 2, s2: 3 },
    })
    render(<Sidebar />)
    expect(screen.getByTestId('term-card').querySelector('.badge')?.textContent).toBe('5')
  })
})

describe('ícone e cor do grupo', () => {
  it('cabeçalho mostra o ícone do grupo e o container carrega a cor (--group-color)', () => {
    useStore.setState({
      projects: [{ id: 1, name: 'X Front', path: '/tmp/a', color: '#f00', icon: '🅰️', groupId: 10 }],
      groups: [{ id: 10, name: 'Projeto X', icon: '🚀', color: '#00ff88' }],
    })
    render(<Sidebar />)
    const group = screen.getByTestId('term-group')
    expect(group.querySelector('.term-group__icon')?.textContent).toBe('🚀')
    expect(group.getAttribute('style')).toContain('--group-color: #00ff88')
  })

  it('grupo sem icon/color (legado) usa defaults sem quebrar', () => {
    useStore.setState({
      projects: [{ id: 1, name: 'A', path: '/tmp/a', color: '#f00', icon: '🅰️', groupId: 10 }],
      groups: [{ id: 10, name: 'Antigo' }],
    })
    render(<Sidebar />)
    expect(screen.getByTestId('term-group').querySelector('.term-group__icon')?.textContent).toBe('🗂️')
  })
})

describe('editor do grupo — overlays não ficam presos na sidebar', () => {
  it('o EmojiPicker abre PORTALADO no body (a .sidebar tem backdrop-filter e aprisionaria o overlay fixed)', async () => {
    useStore.setState({
      projects: [{ id: 1, name: 'A', path: '/tmp/a', color: '#f00', icon: '🅰️', groupId: 10 }],
      groups: [{ id: 10, name: 'G', icon: '🗂️', color: '#7c5cff' }],
    })
    render(<Sidebar />)
    fireEvent.click(screen.getByTestId('term-group').querySelector('.term-group__gear')!)
    // popover do editor (portalado) com o botão de ícone
    const iconBtn = document.querySelector('.group-edit__icon')!
    expect(iconBtn).toBeTruthy()
    fireEvent.click(iconBtn)
    // o overlay do picker existe e NÃO está dentro da sidebar
    const overlays = document.querySelectorAll('.modal-overlay')
    expect(overlays.length).toBeGreaterThan(0)
    expect(document.querySelector('.sidebar .modal-overlay')).toBeNull()
    // e nasce dentro do .overlay-above-popover (z-70): sem ele, o backdrop do
    // editor (.sess-pop__overlay, z-60) intercepta os cliques nos emojis
    expect(document.querySelector('body > .overlay-above-popover .modal-overlay')).toBeTruthy()
  })
})

describe('uma bolinha por engine viva no card', () => {
  const projeto = [{ id: 1, name: 'Alpha', path: '/tmp/a', color: '#f00', icon: '🅰️' }]

  it('três engines vivas → três bolinhas, com o status de cada no title', () => {
    useStore.setState({
      projects: projeto,
      sessions: {
        s1: sess('s1', 1, 'idle', 'claude'),
        s2: sess('s2', 1, 'working', 'codex'),
        s3: sess('s3', 1, 'in_terminal', 'kimi'),
      },
      engines: [CLAUDE, CODEX, { ...CODEX, id: 'kimi', label: 'Kimi Code', icon: '🌙' }],
    })
    render(<Sidebar />)
    const dots = screen.getByTestId('term-card').querySelectorAll('.term-card__dots .status-dot')
    expect(dots.length).toBe(3)
    // ordem = prioridade de status (working > in_terminal > idle)
    const titles = [...dots].map((d) => d.getAttribute('title'))
    expect(titles[0]).toContain('Codex')
    expect(titles.join(' | ')).toContain('Kimi Code')
    expect(titles.join(' | ')).toContain('Claude Code')
  })

  it('sessões paradas não contam como bolinha', () => {
    useStore.setState({
      projects: projeto,
      sessions: {
        s1: sess('s1', 1, 'working', 'claude'),
        s2: sess('s2', 1, 'dead', 'codex'),
        s3: sess('s3', 1, 'stopped', 'kimi'),
      },
    })
    render(<Sidebar />)
    // uma viva só: quem fala é o rosto, e as bolinhas não aparecem
    expect(screen.getByTestId('term-card').querySelectorAll('.term-card__dots .status-dot').length).toBe(0)
    expect(screen.getByTestId('term-card').querySelector('[data-face]')!.getAttribute('data-face')).toBe('working')
  })

  /** As bolinhas deram lugar ao rosto quando há uma engine só — o sinal mudou de
   *  forma, não sumiu. Duas ou mais continuam com uma bolinha cada. */
  it('uma engine só → o rosto assume, sem bolinha repetindo', () => {
    useStore.setState({ projects: projeto, sessions: { s1: sess('s1', 1, 'idle', 'claude') } })
    render(<Sidebar />)
    const card = screen.getByTestId('term-card')
    expect(card.querySelectorAll('.status-dot').length).toBe(0)
    expect(card.querySelector('[data-face]')!.getAttribute('data-face')).toBe('idle')
  })

  it('projeto sem sessão viva não perde o sinal: o rosto dorme', () => {
    useStore.setState({ projects: projeto, sessions: { s1: sess('s1', 1, 'stopped', 'claude') } })
    render(<Sidebar />)
    expect(screen.getByTestId('term-card').querySelector('[data-face]')!.getAttribute('data-face')).toBe('sleeping')
  })
})

describe('motores por terminal no cartão', () => {
  const alphaSoCodex = { id: 1, name: 'Alpha', path: '/tmp/a', color: '#ff0000', icon: '🅰️', engines: ['codex'] }

  it('menu de motor do cartão oferece só os listados', () => {
    useStore.setState({ projects: [alphaSoCodex] })
    render(<Sidebar />)
    fireEvent.click(screen.getByTitle('Reviver'))
    expect(screen.getByText('Codex')).toBeTruthy()
    expect(screen.queryByText('Claude Code')).toBeNull()
  })

  it('cartão abre a sessão parada do motor listado', () => {
    useStore.setState({
      projects: [alphaSoCodex],
      sessions: {
        // a do Claude é mais recente, mas ele saiu da lista
        c1: { ...sess('c1', 1, 'stopped', 'claude'), updatedAt: '2026-11-20T12:00:00Z' },
        x1: { ...sess('x1', 1, 'stopped', 'codex'), updatedAt: '2026-11-20T09:00:00Z' },
      },
    })
    render(<Sidebar />)
    // o cartão mostra a sessão do Codex…
    expect(screen.getByTestId('term-card').querySelector('.engine-badge')?.getAttribute('title')).toBe('Codex')
    // …e, na régua, clicar nele abre a do Codex, não a do Claude escondido
    cleanup()
    useStore.setState({ railMode: true })
    render(<Sidebar />)
    fireEvent.click(screen.getByTitle('Alpha'))
    expect(useStore.getState().activeLocalId).toBe('x1')
    useStore.setState({ railMode: false })
  })
})

it('ignora contagem de tokens mas propaga mudança de estado na lateral', () => {
  const select = sidebarSessions()
  const s = sess('s', 1, 'idle')
  const first = select({ s })
  expect(select({ s: { ...s, contextTokens: 50, contextWindow: 100 } })).toBe(first)
  expect(select({ s: { ...s, compactingSince: 1 } })).not.toBe(first)
})
