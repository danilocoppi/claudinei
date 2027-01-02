import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { NewProjectModal } from '../components/NewProjectModal'
import { useStore } from '../store'
import type { EngineMeta, Project } from '../types'

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((url: any, init: any) => {
    const u = String(url)
    if (u.includes('/api/fs/list')) {
      return Promise.resolve(new Response(JSON.stringify({ path: '/home/u', parent: '/home', entries: [{ name: 'proj', path: '/home/u/proj', isDir: true }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    }
    if (u.endsWith('/api/projects') && init?.method === 'POST') {
      return Promise.resolve(new Response(JSON.stringify({ id: 1, name: 'P', path: '/home/u/proj', color: '#7c5cff', icon: '📁' }), { status: 201, headers: { 'Content-Type': 'application/json' } }))
    }
    return Promise.resolve(new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } }))
  })
})

describe('NewProjectModal', () => {
  it('preview reflete o nome digitado', () => {
    render(<NewProjectModal onClose={() => {}} />)
    fireEvent.change(screen.getByPlaceholderText('Nome do projeto'), { target: { value: 'Meu App' } })
    // o preview mostra o nome
    expect(screen.getAllByText('Meu App').length).toBeGreaterThan(0)
  })

  it('escolher pasta pelo FolderPicker preenche o caminho e permite criar', async () => {
    const onClose = vi.fn()
    render(<NewProjectModal onClose={onClose} />)
    fireEvent.change(screen.getByPlaceholderText('Nome do projeto'), { target: { value: 'P' } })
    fireEvent.click(screen.getByText('Escolher pasta…'))
    await waitFor(() => screen.getByText('Selecionar esta pasta'))
    fireEvent.click(screen.getByText('Selecionar esta pasta'))
    await waitFor(() => expect(screen.getByText('/home/u')).toBeTruthy())
    fireEvent.click(screen.getByText('Criar'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('sem pasta escolhida, Criar fica desabilitado', () => {
    render(<NewProjectModal onClose={() => {}} />)
    fireEvent.change(screen.getByPlaceholderText('Nome do projeto'), { target: { value: 'P' } })
    expect((screen.getByText('Criar') as HTMLButtonElement).disabled).toBe(true)
  })

  it('clicar no backdrop do FolderPicker fecha só o picker, não o modal (mantém os dados)', async () => {
    const onClose = vi.fn()
    render(<NewProjectModal onClose={onClose} />)
    fireEvent.change(screen.getByPlaceholderText('Nome do projeto'), { target: { value: 'Preservar' } })
    fireEvent.click(screen.getByText('Escolher pasta…'))
    await waitFor(() => screen.getByText('Selecionar esta pasta'))
    // clica no overlay do picker (o elemento com a classe modal-overlay mais interno)
    const overlays = document.querySelectorAll('.modal-overlay')
    const pickerOverlay = overlays[overlays.length - 1] as HTMLElement
    fireEvent.click(pickerOverlay)
    // o modal pai continua aberto (onClose NÃO foi chamado) e o nome preservado
    expect(onClose).not.toHaveBeenCalled()
    expect((screen.getByPlaceholderText('Nome do projeto') as HTMLInputElement).value).toBe('Preservar')
  })

  it('pasta que já tem terminal: avisa, mas deixa criar', async () => {
    useStore.setState({ projects: [{ id: 9, name: 'Existente', path: '/home/u', color: '#fff', icon: '📁' } as any] })
    render(<NewProjectModal onClose={() => {}} />)
    fireEvent.change(screen.getByPlaceholderText('Nome do projeto'), { target: { value: 'Segundo' } })
    fireEvent.click(screen.getByText('Escolher pasta…'))
    await waitFor(() => screen.getByText('Selecionar esta pasta'))
    fireEvent.click(screen.getByText('Selecionar esta pasta'))
    await waitFor(() => screen.getByText(/já tem um terminal/i))
    // Aviso, não erro: o botão continua ativo.
    expect((screen.getByText('Criar') as HTMLButtonElement).disabled).toBe(false)
    useStore.setState({ projects: [] })
  })

  it('pasta livre não mostra aviso nenhum', async () => {
    useStore.setState({ projects: [{ id: 9, name: 'Outro', path: '/outro/lugar', color: '#fff', icon: '📁' } as any] })
    render(<NewProjectModal onClose={() => {}} />)
    fireEvent.click(screen.getByText('Escolher pasta…'))
    await waitFor(() => screen.getByText('Selecionar esta pasta'))
    fireEvent.click(screen.getByText('Selecionar esta pasta'))
    expect(screen.queryByText(/já tem um terminal/i)).toBeNull()
    useStore.setState({ projects: [] })
  })

  describe('pasta padrão', () => {
    const PADRAO = '/home/u/Projects'
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    /** Servidor com pasta padrão configurada; `criar` responde o POST de /api/projects. */
    const servidor = (criar: () => Response = () => json({ id: 1, name: 'P', path: `${PADRAO}/x`, color: '#7c5cff', icon: '📁' }, 201)) =>
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any, init: any) => {
        const u = String(url)
        if (u === '/api/settings/default-folder') return json({ path: PADRAO, effective: PADRAO, missing: false })
        if (u.includes('/api/fs/list')) return json({ path: PADRAO, parent: '/home/u', entries: [] })
        if (u === '/api/projects' && init?.method === 'POST') return criar()
        return json([])
      })
    const nome = () => screen.getByPlaceholderText('Nome do projeto')
    const corpoDoPost = (spy: { mock: { calls: unknown[][] } }) =>
      JSON.parse(String((spy.mock.calls.find(([u, i]) => String(u) === '/api/projects' && (i as RequestInit)?.method === 'POST')![1] as RequestInit).body))

    it('vem com a pasta padrão preenchida e já permite criar', async () => {
      servidor()
      render(<NewProjectModal onClose={() => {}} />)
      await waitFor(() => expect(screen.getByText(PADRAO)).toBeTruthy())
      fireEvent.change(nome(), { target: { value: 'P' } })
      expect((screen.getByText('Criar') as HTMLButtonElement).disabled).toBe(false)
    })

    it('trocar a pasta abre o seletor dentro da pasta padrão', async () => {
      const spy = servidor()
      render(<NewProjectModal onClose={() => {}} />)
      await waitFor(() => screen.getByText(PADRAO))
      fireEvent.click(screen.getByText(PADRAO))
      await waitFor(() => screen.getByText('Selecionar esta pasta'))
      expect(spy.mock.calls.some(([u]) => String(u) === `/api/fs/list?path=${encodeURIComponent(PADRAO)}`)).toBe(true)
    })

    it('pasta nova: o nome acompanha o terminal até ser editado e vai como newFolder', async () => {
      const spy = servidor()
      const onClose = vi.fn()
      render(<NewProjectModal onClose={onClose} />)
      await waitFor(() => screen.getByText(PADRAO))
      fireEvent.click(screen.getByRole('checkbox', { name: 'Criar pasta nova dentro desta' }))
      const pasta = () => screen.getByRole('textbox', { name: 'Nome da nova pasta' }) as HTMLInputElement
      fireEvent.change(nome(), { target: { value: 'Meu App' } })
      expect(pasta().value).toBe('meu-app')
      expect(screen.getByText(`Será criada: ${PADRAO}/meu-app`)).toBeTruthy()
      fireEvent.change(pasta(), { target: { value: 'app-x' } })
      fireEvent.change(nome(), { target: { value: 'Meu App 2' } })
      expect(pasta().value).toBe('app-x')
      fireEvent.click(screen.getByText('Criar'))
      await waitFor(() => expect(onClose).toHaveBeenCalled())
      expect(corpoDoPost(spy)).toMatchObject({ name: 'Meu App 2', path: PADRAO, newFolder: 'app-x' })
    })

    it('pasta escolhida antes de a padrão chegar não é trocada pela resposta atrasada', async () => {
      let liberar: (r: Response) => void = () => {}
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
        const u = String(url)
        if (u === '/api/settings/default-folder') return new Promise<Response>((r) => { liberar = r })
        if (u.includes('/api/fs/list')) return json({ path: '/outra', parent: '/', entries: [] })
        return json([])
      })
      render(<NewProjectModal onClose={() => {}} />)
      fireEvent.click(screen.getByText('Escolher pasta…'))
      await waitFor(() => screen.getByText('Selecionar esta pasta'))
      fireEvent.click(screen.getByText('Selecionar esta pasta'))
      await waitFor(() => screen.getByText('/outra'))
      liberar(json({ path: PADRAO, effective: PADRAO, missing: false }))
      await new Promise((r) => setTimeout(r, 20))
      expect(screen.getByText('/outra')).toBeTruthy()
      expect(screen.queryByText(PADRAO)).toBeNull()
    })

    it('pasta nova sem nome deixa Criar desabilitado', async () => {
      servidor()
      render(<NewProjectModal onClose={() => {}} />)
      await waitFor(() => screen.getByText(PADRAO))
      fireEvent.click(screen.getByRole('checkbox', { name: 'Criar pasta nova dentro desta' }))
      fireEvent.change(nome(), { target: { value: '!!!' } })
      expect((screen.getByRole('textbox', { name: 'Nome da nova pasta' }) as HTMLInputElement).value).toBe('')
      expect((screen.getByText('Criar') as HTMLButtonElement).disabled).toBe(true)
    })

    it('pasta que já existe: o erro do servidor aparece e o modal fica', async () => {
      servidor(() => json({ error: `a pasta já existe: ${PADRAO}/meu-app` }, 409))
      const onClose = vi.fn()
      render(<NewProjectModal onClose={onClose} />)
      await waitFor(() => screen.getByText(PADRAO))
      fireEvent.click(screen.getByRole('checkbox', { name: 'Criar pasta nova dentro desta' }))
      fireEvent.change(nome(), { target: { value: 'Meu App' } })
      fireEvent.click(screen.getByText('Criar'))
      await waitFor(() => expect(screen.getByText(/a pasta já existe/)).toBeTruthy())
      expect(onClose).not.toHaveBeenCalled()
    })
  })

  it('modo edição: pré-preenche, trava o path e salva via PATCH', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ id: 7, name: 'Novo Nome', path: '/tmp/x', color: '#111111', icon: '🚀' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }),
    )
    render(<NewProjectModal onClose={() => {}} editProject={{ id: 7, name: 'Velho', path: '/tmp/x', color: '#222222', icon: '📁' }} />)
    expect(screen.getByText('Editar terminal')).toBeTruthy()
    expect((screen.getByPlaceholderText('Nome do projeto') as HTMLInputElement).value).toBe('Velho')
    expect(screen.getByText('/tmp/x')).toBeTruthy() // path visível mas não clicável p/ trocar
    fireEvent.change(screen.getByPlaceholderText('Nome do projeto'), { target: { value: 'Novo Nome' } })
    fireEvent.click(screen.getByText('Salvar'))
    await vi.waitFor(() =>
      expect(spy).toHaveBeenCalledWith('/api/projects/7', expect.objectContaining({ method: 'PATCH' })))
    spy.mockRestore()
  })
})

describe('NewProjectModal — onde fica o terminal novo', () => {
  type Call = { url: string; method: string; body: any }
  let calls: Call[]
  let falharAtribuicao = 0

  const json = (b: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } }))

  beforeEach(() => {
    calls = []
    falharAtribuicao = 0
    useStore.setState({
      projects: [],
      sectors: [{ id: 3, name: 'Clientes' }],
      groups: [{ id: 7, name: 'Backend', sectorId: 3 }, { id: 8, name: 'Solto' }],
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation((url: any, init: any) => {
      const u = String(url)
      const method = init?.method ?? 'GET'
      calls.push({ url: u, method, body: init?.body ? JSON.parse(init.body) : undefined })
      if (u.endsWith('/api/projects') && method === 'POST') return json({ id: 42, name: 'P', path: '/p', color: '#7c5cff', icon: '📁' }, 201)
      if (u.endsWith('/api/groups') && method === 'POST') return json({ id: 90, name: 'Novo' }, 201)
      if (u.endsWith('/api/sectors') && method === 'POST') return json({ id: 91, name: 'Novo' }, 201)
      if (/\/api\/projects\/42\/(group|sector)$/.test(u) && method === 'PATCH') {
        if (falharAtribuicao > 0) { falharAtribuicao--; return json({ error: 'falhou' }, 500) }
        return json({ ok: true })
      }
      if (u === '/api/settings/default-folder') return json({ path: '/p', effective: '/p', missing: false })
      return json([])
    })
  })

  const preencher = async () => {
    render(<NewProjectModal onClose={onClose} />)
    fireEvent.change(screen.getByPlaceholderText('Nome do projeto'), { target: { value: 'P' } })
    await waitFor(() => expect((screen.getByText('Criar') as HTMLButtonElement).disabled).toBe(false))
  }
  let onClose = vi.fn()
  beforeEach(() => { onClose = vi.fn() })
  const escolher = (v: string) => fireEvent.change(screen.getByTestId('new-terminal-placement'), { target: { value: v } })
  const posts = (re: RegExp) => calls.filter((c) => re.test(c.url) && c.method !== 'GET')

  it('padrão é solto: cria o terminal e não mexe em grupo nem setor', async () => {
    await preencher()
    fireEvent.click(screen.getByText('Criar'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(posts(/\/(group|sector)s?$/)).toHaveLength(0)
  })

  it('grupo existente: lista com o setor no rótulo e atribui depois de criar', async () => {
    await preencher()
    expect(screen.getByText('Clientes › Backend')).toBeTruthy()
    escolher('group:7')
    fireEvent.click(screen.getByText('Criar'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(posts(/\/api\/projects\/42\/group$/)[0].body).toEqual({ groupId: 7 })
  })

  it('setor existente', async () => {
    await preencher()
    escolher('sector:3')
    fireEvent.click(screen.getByText('Criar'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(posts(/\/api\/projects\/42\/sector$/)[0].body).toEqual({ sectorId: 3 })
  })

  it('novo setor: exige nome, cria e coloca o terminal nele', async () => {
    await preencher()
    escolher('new-sector')
    expect((screen.getByText('Criar') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByTestId('new-terminal-place-name'), { target: { value: 'Pessoal' } })
    fireEvent.click(screen.getByText('Criar'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(posts(/\/api\/sectors$/)[0].body).toEqual({ name: 'Pessoal' })
    expect(posts(/\/api\/projects\/42\/sector$/)[0].body).toEqual({ sectorId: 91 })
  })

  it('novo grupo dentro de um setor: cria o grupo, move para o setor e coloca o terminal', async () => {
    await preencher()
    escolher('new-group')
    fireEvent.change(screen.getByTestId('new-terminal-place-name'), { target: { value: 'APIs' } })
    fireEvent.change(screen.getByTestId('new-terminal-group-sector'), { target: { value: '3' } })
    fireEvent.click(screen.getByText('Criar'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(posts(/\/api\/groups$/)[0].body).toEqual({ name: 'APIs' })
    expect(posts(/\/api\/groups\/90\/sector$/)[0].body).toEqual({ sectorId: 3 })
    expect(posts(/\/api\/projects\/42\/group$/)[0].body).toEqual({ groupId: 90 })
  })

  /** A 2ª etapa falhou: tentar de novo não pode criar outro terminal nem outro grupo. */
  it('falha ao posicionar: avisa, e a retentativa refaz só o que faltou', async () => {
    falharAtribuicao = 1
    await preencher()
    escolher('new-group')
    fireEvent.change(screen.getByTestId('new-terminal-place-name'), { target: { value: 'APIs' } })
    fireEvent.click(screen.getByText('Criar'))
    await waitFor(() => expect(screen.getByText(/O terminal foi criado/)).toBeTruthy())
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Tentar de novo'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(posts(/\/api\/projects$/)).toHaveLength(1)
    expect(posts(/\/api\/groups$/)).toHaveLength(1)
    expect(posts(/\/api\/projects\/42\/group$/)).toHaveLength(2)
  })

  it('edição não mostra o campo (mover um terminal existente é pelo menu ⋯)', () => {
    render(<NewProjectModal onClose={() => {}} editProject={{ id: 1, name: 'P', path: '/p', color: '#7c5cff', icon: '📁' } as never} />)
    expect(screen.queryByTestId('new-terminal-placement')).toBeNull()
  })
})

describe('NewProjectModal — motores do terminal', () => {
  const meta = (id: string, label: string, extra: Partial<EngineMeta> = {}): EngineMeta => ({
    id, label, icon: id, models: [''], efforts: [], permissions: [], slashSource: 'none', slashCommands: [], ...extra,
  })
  const CLAUDE = meta('claude', 'Claude Code')
  const CODEX = meta('codex', 'Codex')
  const KIMI = meta('kimi', 'Kimi Code', { available: false })

  type Call = { url: string; method: string; body: any }
  let calls: Call[]
  const json = (b: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } }))
  const editado = (engines: string[]): Project => ({ id: 7, name: 'Velho', path: '/tmp/x', color: '#222222', icon: '📁', engines })

  // O que o servidor tem gravado: a rota de motores muda, a listagem devolve.
  let gravado: string[]
  let listagemFalha: boolean

  beforeEach(() => {
    calls = []
    gravado = ['claude']
    listagemFalha = false
    useStore.setState({ engines: [CLAUDE, CODEX, KIMI], projects: [editado(['claude'])], groups: [], sectors: [] })
    vi.spyOn(globalThis, 'fetch').mockImplementation((url: any, init: any) => {
      const u = String(url)
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(init.body) : undefined
      calls.push({ url: u, method, body })
      if (u === '/api/projects/7/engines' && method === 'PATCH') { gravado = body.engines; return json(editado(gravado)) }
      if (u === '/api/projects/7' && method === 'PATCH') return json(editado(gravado))
      if (u.endsWith('/api/projects') && method === 'POST') return json({ id: 42, name: 'P', path: '/p', color: '#7c5cff', icon: '📁', engines: body.engines }, 201)
      if (u === '/api/settings/default-folder') return json({ path: '/p', effective: '/p', missing: false })
      if (u === '/api/projects') return listagemFalha ? json({ error: 'fora do ar' }, 500) : json([editado(gravado)])
      return json([])
    })
  })

  const caixa = (name: RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement
  const enginePatches = () => calls.filter((c) => c.url === '/api/projects/7/engines')

  it('formulário de edição mostra as caixas com a lista e salva com setProjectEngines', async () => {
    const onClose = vi.fn()
    render(<NewProjectModal onClose={onClose} editProject={editado(['claude'])} />)
    expect(caixa(/Claude Code/).checked).toBe(true)
    expect(caixa(/Codex/).checked).toBe(false)
    // o não instalado aparece, com o selo
    expect(caixa(/Kimi Code/).closest('label')?.textContent).toContain('não instalada')
    fireEvent.click(caixa(/Codex/))
    fireEvent.click(screen.getByText('Salvar'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(enginePatches().map((c) => c.body)).toEqual([{ engines: ['claude', 'codex'] }])
    expect(useStore.getState().projects.find((p) => p.id === 7)?.engines).toEqual(['claude', 'codex'])
  })

  it('o Project devolvido pela rota entra no store mesmo se a listagem falhar depois', async () => {
    listagemFalha = true
    render(<NewProjectModal onClose={() => {}} editProject={editado(['claude'])} />)
    fireEvent.click(caixa(/Codex/))
    fireEvent.click(screen.getByText('Salvar'))
    await waitFor(() => expect(screen.getByText('fora do ar')).toBeTruthy())
    expect(useStore.getState().projects.find((p) => p.id === 7)?.engines).toEqual(['claude', 'codex'])
  })

  it('edição sem mexer nos motores não chama setProjectEngines', async () => {
    const onClose = vi.fn()
    render(<NewProjectModal onClose={onClose} editProject={editado(['claude'])} />)
    fireEvent.change(screen.getByPlaceholderText('Nome do projeto'), { target: { value: 'Novo' } })
    fireEvent.click(screen.getByText('Salvar'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(enginePatches()).toEqual([])
  })

  it('formulário não salva sem motor', () => {
    render(<NewProjectModal onClose={() => {}} editProject={editado(['claude'])} />)
    fireEvent.click(caixa(/Claude Code/))
    expect((screen.getByText('Salvar') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Marque pelo menos uma engine.')).toBeTruthy()
  })

  it('formulário preserva id desconhecido ao salvar', async () => {
    const onClose = vi.fn()
    render(<NewProjectModal onClose={onClose} editProject={editado(['claude', 'codex', 'futuro'])} />)
    fireEvent.click(caixa(/Codex/))
    fireEvent.click(screen.getByText('Salvar'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(enginePatches().map((c) => c.body)).toEqual([{ engines: ['claude', 'futuro'] }])
  })

  it('erro ao gravar os motores aparece no formulário e ele fica aberto', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((url: any, init: any) => {
      const u = String(url)
      if (u === '/api/projects/7/engines') return json({ error: 'engines_required' }, 400)
      if (u === '/api/projects/7' && init?.method === 'PATCH') return json(editado(['claude']))
      return json([])
    })
    const onClose = vi.fn()
    render(<NewProjectModal onClose={onClose} editProject={editado(['claude'])} />)
    fireEvent.click(caixa(/Codex/))
    fireEvent.click(screen.getByText('Salvar'))
    await waitFor(() => expect(screen.getByText('Escolha pelo menos uma engine conhecida.')).toBeTruthy())
    expect(onClose).not.toHaveBeenCalled()
  })

  it('criação vem com o padrão marcado e envia engines no createProject', async () => {
    const onClose = vi.fn()
    render(<NewProjectModal onClose={onClose} />)
    expect(caixa(/Claude Code/).checked).toBe(true)
    expect(caixa(/Codex/).checked).toBe(false)
    fireEvent.change(screen.getByPlaceholderText('Nome do projeto'), { target: { value: 'P' } })
    await waitFor(() => expect((screen.getByText('Criar') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(caixa(/Codex/))
    fireEvent.click(screen.getByText('Criar'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    const post = calls.find((c) => c.url.endsWith('/api/projects') && c.method === 'POST')
    expect(post?.body.engines).toEqual(['claude', 'codex'])
  })

  it('sem o Claude instalado, a criação vem com o primeiro instalado', () => {
    useStore.setState({ engines: [{ ...CLAUDE, available: false }, CODEX, KIMI] })
    render(<NewProjectModal onClose={() => {}} />)
    expect(caixa(/Claude Code/).checked).toBe(false)
    expect(caixa(/Codex/).checked).toBe(true)
  })
})

describe('NewProjectModal — perfil (Claude)', () => {
  const CLAUDE: EngineMeta = {
    id: 'claude', label: 'Claude Code', icon: 'claude', models: ['', 'fable', 'opus', 'sonnet', 'haiku'],
    efforts: ['auto', 'low', 'medium', 'high', 'xhigh', 'max', 'ultracode'], permissions: [], slashSource: 'protocol', slashCommands: [],
  }
  const CODEX: EngineMeta = { id: 'codex', label: 'Codex', icon: 'codex', models: [''], efforts: [], permissions: [], slashSource: 'none', slashCommands: [] }
  type Call = { url: string; method: string; body: any }
  let calls: Call[]
  const json = (b: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } }))
  const base: Project = { id: 7, name: 'Velho', path: '/tmp/x', color: '#222222', icon: '📁', engines: ['claude'] }

  beforeEach(() => {
    calls = []
    useStore.setState({ engines: [CLAUDE, CODEX], projects: [base], groups: [], sectors: [] })
    vi.spyOn(globalThis, 'fetch').mockImplementation((url: any, init: any) => {
      const u = String(url)
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(init.body) : undefined
      calls.push({ url: u, method, body })
      if (u === '/api/projects/7/profile' && method === 'PATCH') return json({ ...base, claudeModel: null, claudeEffort: null, subagentModel: null, ...body })
      if (u === '/api/projects/7' && method === 'PATCH') return json(base)
      if (u === '/api/projects') return json([base])
      return json([])
    })
  })

  const select = (name: RegExp) => screen.getByRole('combobox', { name }) as HTMLSelectElement
  const profilePatches = () => calls.filter((c) => c.url === '/api/projects/7/profile')

  it('criação não mostra a seção', () => {
    render(<NewProjectModal onClose={() => {}} />)
    expect(screen.queryByText('Perfil (Claude)')).toBeNull()
  })

  it('edição mostra a seção com o que está gravado; as opções são as do motor (sem ultracode)', () => {
    render(<NewProjectModal onClose={() => {}} editProject={{ ...base, claudeModel: 'sonnet', claudeEffort: 'medium', subagentModel: 'haiku' }} />)
    expect(screen.getByText('Perfil (Claude)')).toBeTruthy()
    expect(select(/Modelo padrão/).value).toBe('sonnet')
    expect(select(/Effort padrão/).value).toBe('medium')
    expect(select(/Modelo dos subagentes/).value).toBe('haiku')
    const models = [...select(/Modelo padrão/).options].map((o) => o.value)
    expect(models).toEqual(['', 'fable', 'opus', 'sonnet', 'haiku'])
    expect(select(/Modelo padrão/).options[0].textContent).toBe('Padrão do Claude Code')
    const efforts = [...select(/Effort padrão/).options].map((o) => o.value)
    expect(efforts).toEqual(['', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect([...select(/Modelo dos subagentes/).options].map((o) => o.value)).toEqual(['', 'sonnet', 'haiku', 'opus', 'adaptive'])
  })

  it('o aviso da regra dos subagentes só aparece fora de "herdar"', () => {
    render(<NewProjectModal onClose={() => {}} editProject={base} />)
    expect(select(/Modelo dos subagentes/).value).toBe('')
    expect(screen.queryByTestId('profile-subagent-warning')).toBeNull()
    fireEvent.change(select(/Modelo dos subagentes/), { target: { value: 'sonnet' } })
    expect(screen.getByTestId('profile-subagent-warning').textContent).toContain('subagentes no modelo do chat')
  })

  it('Salvar grava o perfil quando mudou', async () => {
    const onClose = vi.fn()
    render(<NewProjectModal onClose={onClose} editProject={base} />)
    fireEvent.change(select(/Modelo padrão/), { target: { value: 'sonnet' } })
    fireEvent.change(select(/Effort padrão/), { target: { value: 'low' } })
    fireEvent.change(select(/Modelo dos subagentes/), { target: { value: 'haiku' } })
    fireEvent.click(screen.getByText('Salvar'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(profilePatches().map((c) => c.body)).toEqual([{ claudeModel: 'sonnet', claudeEffort: 'low', subagentModel: 'haiku' }])
  })

  it('voltar ao padrão manda null', async () => {
    const onClose = vi.fn()
    render(<NewProjectModal onClose={onClose} editProject={{ ...base, claudeModel: 'opus', claudeEffort: 'high', subagentModel: 'sonnet' }} />)
    fireEvent.change(select(/Modelo padrão/), { target: { value: '' } })
    fireEvent.change(select(/Effort padrão/), { target: { value: '' } })
    fireEvent.change(select(/Modelo dos subagentes/), { target: { value: '' } })
    fireEvent.click(screen.getByText('Salvar'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(profilePatches().map((c) => c.body)).toEqual([{ claudeModel: null, claudeEffort: null, subagentModel: null }])
  })

  it('sem mexer no perfil, Salvar não o grava', async () => {
    const onClose = vi.fn()
    render(<NewProjectModal onClose={onClose} editProject={base} />)
    fireEvent.change(screen.getByPlaceholderText('Nome do projeto'), { target: { value: 'Novo' } })
    fireEvent.click(screen.getByText('Salvar'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(profilePatches()).toEqual([])
  })

  it('terminal sem o Claude marcado não mostra a seção', () => {
    render(<NewProjectModal onClose={() => {}} editProject={{ ...base, engines: ['codex'] }} />)
    expect(screen.queryByText('Perfil (Claude)')).toBeNull()
  })
})

describe('lista dos outros motores', () => {
  const engine = (id: string, label: string, more: Partial<EngineMeta> = {}) =>
    ({ id, label, icon: '◇', models: [''], efforts: [], permissions: [], slashSource: 'none', slashCommands: [], ...more }) as unknown as EngineMeta
  it('diz uma vez só o que vale para todos os ACP e põe a frase do Pi embaixo do nome, e não ao lado', () => {
    const off = { available: false, acp: true } as Partial<EngineMeta>
    useStore.setState({ engines: [engine('claude', 'Claude Code'), engine('kimi', 'Kimi Code', { available: false }), engine('grok', 'Grok Build', off), engine('pi', 'Pi', off), engine('vibe', 'Mistral Vibe', off)] })
    render(<NewProjectModal onClose={() => {}} />)
    const others = document.querySelector('.project-engines details')!
    expect(others.textContent!.match(/Não testado com conta real/g)).toHaveLength(1)
    const rows = [...others.querySelectorAll('.engine-row')].map((r) => [r.querySelector('.engine-row__name')!.firstChild!.textContent, r.querySelector('small')?.textContent ?? '', r.querySelector('.engine-row__state')?.textContent ?? ''])
    expect(rows).toEqual([['Kimi Code', '', 'não instalada'], ['Grok Build', '', 'não instalada'],
      ['Pi', 'Pi indisponível. O agente executa ferramentas sem pedir licença.', ''], ['Mistral Vibe', '', 'não instalada']])
    // Marcado, ele sobe para a lista de cima e leva o aviso com ele.
    fireEvent.click(screen.getByRole('checkbox', { name: /Grok Build/ }))
    expect(document.querySelector('.project-engines > .engine-row small')?.textContent).toBe('ACP · Não testado com conta real')
  })
})
