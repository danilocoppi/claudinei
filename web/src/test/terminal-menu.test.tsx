import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, within } from '@testing-library/react'
import { Sidebar } from '../components/Sidebar'
import { TerminalMenu } from '../components/TerminalMenu'
import { useStore } from '../store'
import { DEFAULT_APPEARANCE } from '../appearance'
import type { EngineMeta } from '../types'

const CLAUDE: EngineMeta = {
  id: 'claude', label: 'Claude Code', icon: 'claude', models: [''], efforts: ['auto'],
  permissions: ['default'], slashSource: 'protocol', slashCommands: [],
}

/** `localApps` diz o que a máquina oferece; o resto responde vazio. */
const stubFetch = (localApps: Record<string, boolean> = { folder: true, vscode: true, terminal: true }) =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const body = String(url).includes('/api/local-apps') ? localApps : {}
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })

beforeEach(() => {
  useStore.setState({
    projects: [{ id: 1, name: 'Alpha', path: '/home/u/projetos/alpha', color: '#fff', icon: '🅰️', groupId: 10 }],
    groups: [{ id: 10, name: 'Backend' }, { id: 20, name: 'Infra' }],
    sectors: [{ id: 100, name: 'Produto' }],
    schedules: [], sessions: {}, chat: {}, unread: {}, streaming: {}, historyLoadedFor: {},
    view: 'dashboard', engines: [CLAUDE], appearance: DEFAULT_APPEARANCE,
    me: { setupRequired: false, id: 1, username: 'u', isAdmin: true },
  })
  localStorage.clear()
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const openMenu = async () => {
  render(<Sidebar />)
  // o cabeçalho do grupo também tem um ⚙ "Opções": o escopo evita o empate
  const card = await screen.findByTestId('term-card')
  fireEvent.click(within(card).getByTitle('Opções'))
  return within(document.querySelector('.sess-pop') as HTMLElement)
}

describe('ações locais no menu do terminal', () => {
  it('abre a agenda do cartão mesmo sem sessão e sem acordar o terminal', async () => {
    stubFetch()
    const pop = await openMenu()
    fireEvent.click(pop.getByRole('button', { name: 'Agendas' }))
    expect(useStore.getState()).toMatchObject({ view: 'schedules', schedulesProjectId: 1, sessions: {} })
  })

  it('oferece abrir pasta, VS Code e terminal quando a máquina tem os três', async () => {
    stubFetch()
    const pop = await openMenu()
    await vi.waitFor(() => expect(pop.getByText(/abrir pasta/i)).toBeTruthy())
    expect(pop.getByText(/vs code/i)).toBeTruthy()
    expect(pop.getByText(/abrir terminal/i)).toBeTruthy()
  })

  /**
   * Quem decide é o SERVIDOR: ele sabe se a requisição é local E se o binário
   * existe. Um item que não vai funcionar é pior que item nenhum — e sem ele não
   * há erro a explicar.
   */
  it('esconde o que a máquina não oferece', async () => {
    stubFetch({ folder: true, vscode: false, terminal: false })
    const pop = await openMenu()
    await vi.waitFor(() => expect(pop.getByText(/abrir pasta/i)).toBeTruthy())
    expect(pop.queryByText(/vs code/i)).toBeNull()
    expect(pop.queryByText(/abrir terminal/i)).toBeNull()
  })

  it('fora do localhost o servidor nega tudo, e nenhum item aparece', async () => {
    stubFetch({ folder: false, vscode: false, terminal: false })
    const pop = await openMenu()
    await vi.waitFor(() => expect(pop.getByText(/copiar caminho/i)).toBeTruthy())
    expect(pop.queryByText(/abrir pasta/i)).toBeNull()
  })

  it('clicar manda a AÇÃO, não um comando', async () => {
    const spy = stubFetch()
    const pop = await openMenu()
    await vi.waitFor(() => expect(pop.getByText(/abrir pasta/i)).toBeTruthy())
    fireEvent.click(pop.getByText(/abrir pasta/i))
    await vi.waitFor(() => {
      const call = spy.mock.calls.find(([u]) => String(u).includes('/projects/1/open'))
      expect(call).toBeTruthy()
      expect(JSON.parse(String((call![1] as RequestInit).body))).toEqual({ action: 'folder' })
    })
  })

  /** Copiar não depende de máquina nenhuma: vale sempre. */
  it('copiar caminho aparece mesmo sem nada instalado', async () => {
    stubFetch({ folder: false, vscode: false, terminal: false })
    const pop = await openMenu()
    expect(pop.getByText(/copiar caminho/i)).toBeTruthy()
  })

  it('copiar caminho põe o caminho do projeto na área de transferência', async () => {
    stubFetch()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })
    const pop = await openMenu()
    fireEvent.click(pop.getByText(/copiar caminho/i))
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('/home/u/projetos/alpha'))
  })
})

describe('grupo e setor viram dropdown', () => {
  it('um select para grupo e outro para setor, em vez de listas', async () => {
    stubFetch()
    const pop = await openMenu()
    const group = pop.getByTestId('menu-group') as HTMLSelectElement
    const sector = pop.getByTestId('menu-sector') as HTMLSelectElement
    expect(group.value).toBe('10')                       // o grupo atual vem selecionado
    expect(within(group).getByText('Infra')).toBeTruthy()
    expect(sector.value).toBe('')                        // sem setor
  })

  it('escolher um grupo move o terminal', async () => {
    const spy = stubFetch()
    const pop = await openMenu()
    fireEvent.change(pop.getByTestId('menu-group'), { target: { value: '20' } })
    await vi.waitFor(() =>
      expect(spy).toHaveBeenCalledWith('/api/projects/1/group', expect.objectContaining({ method: 'PATCH' })))
  })

  it('a opção vazia tira do grupo', async () => {
    const spy = stubFetch()
    const pop = await openMenu()
    fireEvent.change(pop.getByTestId('menu-group'), { target: { value: '' } })
    await vi.waitFor(() => {
      const call = spy.mock.calls.find(([u]) => String(u).includes('/projects/1/group'))
      expect(JSON.parse(String((call![1] as RequestInit).body))).toEqual({ groupId: null })
    })
  })

  it('o atalho de criar grupo continua ali', async () => {
    stubFetch()
    const pop = await openMenu()
    expect(pop.getByPlaceholderText(/novo grupo/i)).toBeTruthy()
  })
})

/**
 * O menu tinha seis ações numa lista corrida, e Excluir era a SEGUNDA — encostada
 * em Editar, no ponto de maior tráfego do menu. Agora ele diz do que é feito:
 * a ação do terminal em cima, o que abre nesta máquina no meio, a arrumação
 * depois, e o irreversível sozinho no fim.
 */
describe('o menu diz do que é feito', () => {
  it('separa as seções em vez de empilhar tudo', async () => {
    stubFetch()
    const pop = await openMenu()
    await vi.waitFor(() => expect(pop.getByText(/abrir pasta/i)).toBeTruthy())
    expect(document.querySelectorAll('.sess-pop__sep').length).toBeGreaterThanOrEqual(2)
  })

  /**
   * As quatro ações somem quando se acessa de outra máquina — o rótulo é o que
   * explica por quê, em vez de o menu simplesmente encolher sem dizer nada.
   */
  it('as ações da máquina vêm sob um rótulo que explica o sumiço', async () => {
    stubFetch()
    const pop = await openMenu()
    await vi.waitFor(() => expect(pop.getByText(/nesta máquina/i)).toBeTruthy())
  })

  it('sem nada instalado, o rótulo não fica sozinho anunciando uma seção vazia', async () => {
    stubFetch({ folder: false, vscode: false, terminal: false })
    const pop = await openMenu()
    await vi.waitFor(() => expect(pop.getByText(/copiar caminho/i)).toBeTruthy())
    expect(pop.getByText(/nesta máquina/i)).toBeTruthy() // copiar caminho é dela também
  })

  /** Irreversível no fim, longe do caminho do ponteiro, e marcado como perigo. */
  it('excluir é o último item, e se apresenta como perigo', async () => {
    stubFetch()
    const pop = await openMenu()
    await vi.waitFor(() => expect(pop.getByText(/abrir pasta/i)).toBeTruthy())
    const itens = [...document.querySelectorAll('.sess-pop__item')]
    const excluir = itens.at(-1)!
    expect(excluir.textContent).toMatch(/excluir/i)
    expect(excluir.className).toMatch(/danger/)
  })

  /**
   * Os ícones eram emoji improvisados: um TECLADO para o VS Code, um bloco cheio
   * (▮) para o terminal e uma ETIQUETA para copiar caminho. Nenhum dizia o que a
   * ação faz, e nenhum pegava a cor do tema.
   */
  it('quem não administra não vê o que é de administrador, e o resto continua', async () => {
    useStore.setState({ me: { setupRequired: false, id: 2, username: 'v', isAdmin: false, projectIds: [1] } })
    stubFetch()
    // O ⋮ do cartão é de quem administra; o do título da conversa usa o mesmo menu.
    render(<TerminalMenu project={useStore.getState().projects[0]} x={0} y={0} onDone={() => {}} />)
    const pop = within(document.querySelector('.sess-pop') as HTMLElement)
    for (const gone of ['Controle remoto', 'Git worktree', 'Automações', 'Uso de credenciais', 'Novo terminal Race']) expect(pop.queryByRole('button', { name: gone })).toBeNull()
    for (const kept of ['Fixar', 'Assentar', 'Adiar', 'Agendas', 'Copiar caminho', 'Editar', 'Excluir']) expect(pop.getByRole('button', { name: kept })).toBeTruthy()
  })

  it('abre com o foco no primeiro item, anda com as setas e devolve o foco no Escape', async () => {
    stubFetch()
    const done = vi.fn()
    const opener = document.body.appendChild(document.createElement('button'))
    opener.focus()
    const view = render(<TerminalMenu project={useStore.getState().projects[0]} x={0} y={0} onDone={done} />)
    const first = document.activeElement as HTMLElement
    expect(first).toBe(document.querySelector('.sess-pop__item'))
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(document.querySelectorAll('.sess-pop__item')[1])
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(done).toHaveBeenCalledTimes(1)
    view.unmount()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  it('cada ação tem desenho, não emoji', async () => {
    stubFetch()
    const pop = await openMenu()
    await vi.waitFor(() => expect(pop.getByText(/abrir pasta/i)).toBeTruthy())
    for (const rotulo of [/editar/i, /abrir pasta/i, /vs code/i, /abrir terminal/i, /copiar caminho/i, /excluir/i]) {
      const item = [...document.querySelectorAll('.sess-pop__item')].find((el) => rotulo.test(el.textContent ?? ''))!
      expect(item.querySelector('svg'), String(rotulo)).toBeTruthy()
      expect(item.textContent, String(rotulo)).not.toMatch(/[⌨▮🏷✏🗑📁]/)
    }
  })
})
