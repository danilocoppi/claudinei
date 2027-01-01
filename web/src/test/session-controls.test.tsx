import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent } from '@testing-library/react'
import { SessionControls } from '../components/SessionControls'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import type { EngineMeta, SessionInfo } from '../types'
import { CODEX_FALLBACK_CATALOG } from '../../../shared/codex-models'

const sess = (o: Partial<SessionInfo> = {}): SessionInfo =>
  ({ localId: 's1', projectId: 1, status: 'idle', engineSessionId: 'c', updatedAt: 'x', model: 'opus', permissionMode: 'bypassPermissions', engine: 'claude', ...o })

// Espelha as capabilities reais do backend (server/src/engine/{claude,codex}).
const CLAUDE: EngineMeta = {
  contextManagement: true, id: 'claude', label: 'Claude Code', icon: 'claude',
  models: ['', 'fable', 'opus', 'sonnet', 'haiku'],
  efforts: ['auto', 'low', 'medium', 'high', 'xhigh', 'max', 'ultracode'],
  permissions: ['bypassPermissions', 'default', 'auto', 'acceptEdits', 'plan'],
  slashSource: 'protocol', slashCommands: [],
}
const CODEX: EngineMeta = {
  contextManagement: true, id: 'codex', label: 'Codex', icon: '◆',
  models: ['', 'gpt-5.6-sol', 'gpt-5.6-terra'],
  efforts: ['low', 'medium', 'high', 'xhigh'],
  permissions: [],
  slashSource: 'curated', slashCommands: ['model', 'approvals', 'init', 'compact', 'review', 'diff', 'mcp', 'undo'],
}

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(sess({ permissionMode: 'plan' })), { status: 200, headers: { 'Content-Type': 'application/json' } }))
  useStore.setState({ engines: [CLAUDE, CODEX] })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const renderWithWs = (session: SessionInfo, send = vi.fn()) => {
  render(<WsContext.Provider value={{ send }}><SessionControls session={session} /></WsContext.Provider>)
  return send
}

describe('SessionControls', () => {
  it('abre a ajuda de cada configuração separadamente, sem mudar os seletores', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async () => Response.json({ minutes: 30, pct: 60 }))
    renderWithWs(sess({ engine: 'codex' }))
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    const select = await screen.findByTestId('auto-compact-select') as HTMLSelectElement
    const rest = screen.getByRole('button', { name: 'Ajuda sobre Repouso automático do Codex' })
    const compact = screen.getByRole('button', { name: 'Ajuda sobre Auto-compactar em' })
    const hint = (button: HTMLElement) => document.getElementById(button.getAttribute('aria-controls')!)!
    expect(hint(rest).hidden).toBe(true)
    expect(hint(compact).hidden).toBe(true)
    fireEvent.click(rest)
    expect(hint(rest).hidden).toBe(false)
    expect(hint(compact).hidden).toBe(true)
    fireEvent.click(compact)
    expect(hint(compact).hidden).toBe(false)
    expect(compact.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(rest)
    expect(hint(rest).hidden).toBe(true)
    expect(select.value).toBe('60')
    expect(select.closest('label')?.hasAttribute('title')).toBe(false)
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(false)
  })

  it('admin altera o tempo de repouso de todos os terminais Codex', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async (url, options) => {
      if (String(url).endsWith('/codex-auto-rest')) {
        return Response.json({ minutes: options?.method === 'PUT' ? 30 : 0 })
      }
      return Response.json({})
    })
    renderWithWs(sess({ engine: 'codex' }))
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    const select = await screen.findByLabelText('Repouso automático do Codex') as HTMLSelectElement
    await vi.waitFor(() => expect(select.value).toBe('0'))
    fireEvent.change(select, { target: { value: '30' } })
    await vi.waitFor(() => expect(select.value).toBe('30'))
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/codex-auto-rest',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ minutes: 30 }) }))
  })

  it('salva o perfil do motor no navegador e aplica modelo e esforço juntos', async () => {
    localStorage.clear()
    const send = renderWithWs(sess({engine:'codex', model:'gpt-5.6-sol'}))
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    fireEvent.click(screen.getByText('Perfis de execução'))
    const mode = await screen.findByRole('combobox', { name:'Perfis de execução' })
    fireEvent.change(mode, { target:{ value:'quick' } })
    const panel = mode.closest('details')!
    fireEvent.click(panel.querySelector('button')!)
    expect(panel.textContent).toContain('Rápido ✓')
    fireEvent.click(screen.getByText('Aplicar perfil'))
    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/sessions/s1/options',
      expect.objectContaining({body: JSON.stringify({model:'gpt-5.6-sol', effort:'low'})})))
    expect(send).not.toHaveBeenCalled()
  })
  it('envia o limite escolhido com o perfil e permite voltar à preferência geral', async () => {
    localStorage.clear()
    vi.mocked(globalThis.fetch).mockImplementation(async () => Response.json(sess({engine:'codex'})))
    renderWithWs(sess({engine:'codex', model:'gpt-5.6-sol', contextCap:64000}))
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    fireEvent.click(screen.getByText('Perfis de execução'))
    const cap = await screen.findByRole('combobox', {name:/Compactar ao atingir/})
    fireEvent.change(cap, {target:{value:'32000'}})
    fireEvent.click(screen.getByText('Aplicar perfil'))
    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/sessions/s1/options',
      expect.objectContaining({body:expect.stringContaining('"contextCap":32000')})))
    await vi.waitFor(() => expect(screen.queryByText('Aplicar perfil')).toBeNull())
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    fireEvent.click(screen.getByText('Perfis de execução'))
    fireEvent.click(await screen.findByText('Aplicar perfil'))
    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/sessions/s1/options',
      expect.objectContaining({body:expect.stringContaining('"contextCap":0')})))
  })
  it('repouso é manual e exclusivo de uma conversa ociosa do Codex', async () => {
    renderWithWs(sess({engine:'codex'}))
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    fireEvent.click(screen.getByText(/Colocar Codex em repouso/))
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/sessions/s1/rest',expect.objectContaining({method:'POST'}))
  })
  describe('catálogo atual do Codex', () => {
    beforeEach(() => useStore.setState({ engines: [{ ...CODEX, ...CODEX_FALLBACK_CATALOG }], sessionEffort: {} }))
    it('confirma modelo e esforço compatível juntos',async()=>{
      renderWithWs(sess({engine:'codex',model:'gpt-6-astra',effort:'ultra'}))
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      fireEvent.click(screen.getByText('GPT-6-Luna'))
      const accept=screen.getByRole('button',{name:/aplicar.*luna.*medium/i})
      expect(globalThis.fetch).not.toHaveBeenCalledWith('/api/sessions/s1/options',expect.anything())
      fireEvent.click(accept)
      await vi.waitFor(()=>expect(globalThis.fetch).toHaveBeenCalledWith('/api/sessions/s1/options',
        expect.objectContaining({body:JSON.stringify({model:'gpt-6-luna',effort:'medium'})})))
    })
    it('Astra oferece max/ultra e envia ultra pelo PATCH, sem mensagem ao agente', async () => {
      const send = renderWithWs(sess({ engine: 'codex', model: 'gpt-6-astra' }))
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      expect(screen.getByText('GPT-6-Astra')).toBeTruthy()
      expect(screen.getByText('max')).toBeTruthy()
      fireEvent.click(screen.getByText('ultra'))
      await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/sessions/s1/options',
        expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ effort: 'ultra' }) })))
      expect(send).not.toHaveBeenCalled()
    })
    it('6.1 Sol oferece max/ultra e mostra o nome publicado pela CLI', () => {
      renderWithWs(sess({ engine: 'codex', model: 'gpt-6.1-sol' }))
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      expect(screen.getByText('GPT-6.1-Sol').closest('.sess-pop__item')?.classList.contains('active')).toBe(true)
      expect(screen.getByText('max')).toBeTruthy()
      expect(screen.getByText('ultra')).toBeTruthy()
    })
    it.each([
      ['gpt-6-luna', true], ['gpt-5.6-luna', true],
    ])('%s mostra apenas os efforts que suporta', (model, hasMax) => {
      renderWithWs(sess({ engine: 'codex', model }))
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      expect(!!screen.queryByText('max')).toBe(hasMax)
      expect(screen.queryByText('ultra')).toBeNull()
      expect(screen.getByText('auto (padrão)')).toBeTruthy()
    })
    it('Padrão usa os efforts do modelo configurado na CLI', () => {
      useStore.setState({ engines: [{ ...CODEX, ...CODEX_FALLBACK_CATALOG, defaultModel: 'gpt-6.3-astra' }] })
      renderWithWs(sess({ engine: 'codex', model: null }))
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      expect(screen.getByText('persistent')).toBeTruthy()
    })
    it('exibe o nome do 6.1 Sol, mas envia o id da CLI ao trocar', async () => {
      renderWithWs(sess({ engine: 'codex', model: 'gpt-6.2-sol' }))
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      expect(screen.getByText('GPT-6.2-Sol').closest('.sess-pop__item')?.classList.contains('active')).toBe(true)
      expect(screen.queryByText('persistent')).toBeNull()
      fireEvent.click(screen.getByText('GPT-6.1-Sol'))
      await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/sessions/s1/options',
        expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ model: 'gpt-6.1-sol' }) })))
    })
  })
  it('pill discreto (só engrenagem) abre o popover mostrando o modelo atual', () => {
    render(<SessionControls session={sess()} />)
    // o pill não exibe mais o texto do modelo — só a engrenagem
    expect(screen.getByTestId('session-controls-pill').textContent).toContain('⚙')
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    expect(screen.getByText(/^Opus\b/)).toBeTruthy() // o modelo aparece no popover
    expect(screen.getByText('Plano')).toBeTruthy() // label pt do modo plan (setup fixa pt-BR)
  })

  it('clicar um modo faz PATCH /options', async () => {
    render(<SessionControls session={sess()} />)
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    fireEvent.click(screen.getByText('Plano'))
    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/sessions/s1/options', expect.objectContaining({ method: 'PATCH' })))
  })

  describe('turno em andamento', () => {
    // O pill ficava `disabled`: o clique não abria nada e o browser nem mostra o
    // title de um botão desabilitado — parecia quebrado. Agora abre e explica.
    it('o menu ABRE (não fica morto) e a dica aparece no título do pill', () => {
      render(<SessionControls session={sess({ status: 'working' })} />)
      const pill = screen.getByTestId('session-controls-pill') as HTMLButtonElement
      expect(pill.disabled).toBe(false)
      expect(pill.title).toContain('aguarde o turno atual terminar')
      fireEvent.click(pill)
      expect(screen.getByText(/^Opus\b/)).toBeTruthy()
    })

    it('clicar num modelo durante o turno não dispara PATCH (e o item aparece inerte)', () => {
      render(<SessionControls session={sess({ status: 'working' })} />)
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      const item = screen.getByText(/^Opus\b/).closest('.sess-pop__item') as HTMLElement
      expect(item.className).toContain('sess-pop__item--off')
      fireEvent.click(item)
      // abrir o popover busca o limiar do auto-compact (GET) — o que não pode
      // haver é o PATCH da troca de modelo
      const patches = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')
      expect(patches).toHaveLength(0)
    })

    it('effort CONTINUA disponível durante o turno (o backend aceita)', () => {
      render(<SessionControls session={sess({ status: 'working' })} />)
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      const high = screen.getByText('high').closest('.sess-pop__item') as HTMLElement
      expect(high.className).not.toContain('sess-pop__item--off')
    })

    it('sessão ociosa: modelo continua clicável e faz PATCH', async () => {
      render(<SessionControls session={sess()} />)
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      fireEvent.click(screen.getByText(/^Opus\b/))
      await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith(
        '/api/sessions/s1/options',
        expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ model: 'opus' }) }),
      ))
    })
  })

  describe('effort', () => {
    // slashCommands simula o farejamento do evento `init` do protocolo do Claude,
    // que traz 'effort' entre os slash commands — é essa lista (não um hardcode de
    // engine) que decide se o /effort é enviado como mensagem de chat (SP-C Task 5).
    beforeEach(() => { useStore.setState({ sessionEffort: {}, chat: {}, sessions: {}, unread: {}, streaming: {}, slashCommands: ['compact', 'cost', 'context', 'usage', 'clear', 'model', 'mcp', 'agents', 'effort'] }) })

    it('popover lista os 7 níveis com auto (padrão) marcado por default', () => {
      renderWithWs(sess())
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      for (const lvl of ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode']) {
        expect(screen.getByText(lvl)).toBeTruthy()
      }
      const auto = screen.getByText('auto (padrão)')
      expect(auto.closest('.sess-pop__item')?.querySelector('.sess-pop__check')).toBeTruthy()
    })

    it('clicar um nível envia /effort <nível> como mensagem e registra no chat local', () => {
      const send = renderWithWs(sess())
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      fireEvent.click(screen.getByText('xhigh'))
      expect(send).toHaveBeenCalledWith({ type: 'send_message', localId: 's1', text: '/effort xhigh' })
      const chat = useStore.getState().chat['s1'] ?? []
      expect(chat.some((i) => i.kind === 'user_text' && i.text === '/effort xhigh')).toBe(true)
    })

    it('clicar um nível persistível também faz PATCH /options com o effort', async () => {
      renderWithWs(sess())
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      fireEvent.click(screen.getByText('max'))
      await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/sessions/s1/options',
        expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ effort: 'max' }) })))
    })

    it('ultracode NÃO persiste (só aplica na sessão atual) e mostra a dica', async () => {
      renderWithWs(sess())
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      fireEvent.click(screen.getByText('ultracode'))
      // nenhuma chamada PATCH com effort
      const patches = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === 'PATCH' && String((init as RequestInit).body).includes('effort'))
      expect(patches).toHaveLength(0)
      useStore.setState({ sessionEffort: { s1: 'ultracode' } })
      expect(await screen.findByText(/ultracode/i, { selector: '.sess-pop__warn' })).toBeTruthy()
    })

    it('✓ usa o persistido (session.effort) quando não há valor farejado', () => {
      renderWithWs(sess({ effort: 'high' }))
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      expect(screen.getByText('high').closest('.sess-pop__item')?.querySelector('.sess-pop__check')).toBeTruthy()
    })

    it('✓ segue o valor farejado no store', () => {
      useStore.setState({ sessionEffort: { s1: 'max' } })
      renderWithWs(sess())
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      const max = screen.getByText('max')
      expect(max.closest('.sess-pop__item')?.querySelector('.sess-pop__check')).toBeTruthy()
      expect(screen.getByText('auto (padrão)').closest('.sess-pop__item')?.querySelector('.sess-pop__check')).toBeNull()
    })
  })

  describe('sessão Codex (SP-C Task 5: controls dirigidos pela engine)', () => {
    const codexSess = (o: Partial<SessionInfo> = {}) => sess({ engine: 'codex', model: 'gpt-5.6-sol', ...o })

    it('esconde a seção de permissão (Codex não tem permissions)', () => {
      render(<SessionControls session={codexSess()} />)
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      expect(screen.queryByText('Permissão')).toBeNull() // eyebrow da seção (pt-BR fixado no setup)
    })

    it('lista os efforts do Codex (sem auto/ultracode, que são só do Claude)', () => {
      render(<SessionControls session={codexSess()} />)
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      for (const lvl of CODEX.efforts) expect(screen.getByText(lvl)).toBeTruthy()
      expect(screen.queryByText('ultracode')).toBeNull()
    })

    it('lista os modelos do Codex, com o id cru como label (sem chave i18n)', () => {
      render(<SessionControls session={codexSess()} />)
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      expect(screen.getByText('gpt-5.6-sol')).toBeTruthy()
      expect(screen.getByText('gpt-5.6-terra')).toBeTruthy()
    })

    it('clicar um effort do Codex faz PATCH mas NÃO envia /effort como mensagem (curada não traz "effort")', async () => {
      const send = vi.fn()
      useStore.setState({ sessionEffort: {}, chat: {}, sessions: {}, unread: {}, streaming: {} })
      render(<WsContext.Provider value={{ send }}><SessionControls session={codexSess()} /></WsContext.Provider>)
      fireEvent.click(screen.getByTestId('session-controls-pill'))
      fireEvent.click(screen.getByText('high'))

      await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/sessions/s1/options',
        expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ effort: 'high' }) })))
      expect(send).not.toHaveBeenCalled()
    })
  })
})

describe('contexto: compactar agora + auto-compact', () => {
  const jsonFor = (url: string) =>
    String(url).includes('/api/auto-compact')
      ? new Response(JSON.stringify({ pct: 70 }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      : new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })

  it.each(['claude', 'codex'])('Compactar agora envia /compact pelo WS e registra no chat local (%s)', (engine) => {
    vi.mocked(globalThis.fetch).mockImplementation((async (u: string) => jsonFor(u)) as never)
    useStore.setState({ chat: {} })
    const send = renderWithWs(sess({ engine }))
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    fireEvent.click(screen.getByTestId('compact-now'))
    expect(send).toHaveBeenCalledWith({ type: 'send_message', localId: 's1', text: '/compact' })
    expect((useStore.getState().chat['s1'] ?? []).some((i) => i.kind === 'user_text' && i.text === '/compact')).toBe(true)
  })

  it('durante o turno o item fica inerte (o /compact abriria fila no meio do trabalho)', () => {
    vi.mocked(globalThis.fetch).mockImplementation((async (u: string) => jsonFor(u)) as never)
    const send = renderWithWs(sess({ status: 'working' }))
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    const item = screen.getByTestId('compact-now')
    expect(item.className).toContain('sess-pop__item--off')
    fireEvent.click(item)
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ text: '/compact' }))
  })

  it('seção não existe para engine sem capacidade de compactação', () => {
    vi.mocked(globalThis.fetch).mockImplementation((async (u: string) => jsonFor(u)) as never)
    useStore.setState({ engines: [{ ...CODEX, contextManagement: false }] })
    render(<SessionControls session={sess({ engine: 'codex' })} />)
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    expect(screen.queryByTestId('compact-now')).toBeNull()
  })

  it('distingue nativo de Off e só mostra Off após confirmação, mesmo durante uma compactação', async () => {
    let confirm!: (r: Response) => void
    const pending = new Promise<Response>(resolve => { confirm = resolve })
    vi.mocked(globalThis.fetch).mockImplementation(async (u, init) => {
      if (!String(u).includes('/api/auto-compact')) return Response.json({})
      return init?.method === 'PUT' ? pending : Response.json({ pct: 0, native: true })
    })
    render(<SessionControls session={sess({ status: 'working', compactingSince: 123 })} />)
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    const select = await screen.findByTestId('auto-compact-select') as HTMLSelectElement
    expect(select.value).toBe('native')
    expect(screen.getByText(/use Parar/)).toBeTruthy()
    fireEvent.change(select, { target: { value: '0' } })
    expect(select.disabled).toBe(true)
    expect(select.value).toBe('native')
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/auto-compact', expect.objectContaining({ body: '{"pct":0}' }))
    confirm(Response.json({ pct: 0, failed: 1 }))
    await vi.waitFor(() => expect(select.value).toBe('0'))
    expect(select.disabled).toBe(false)
    expect(screen.getByRole('alert').textContent).toContain('sem confirmação')
  })

  it('conserva o percentual confirmado quando o PUT falha', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async (u, init) =>
      init?.method === 'PUT' ? Response.json({ error: 'falha de gravação' }, { status: 500 }) : jsonFor(String(u)))
    render(<SessionControls session={sess()} />)
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    const select = await screen.findByTestId('auto-compact-select') as HTMLSelectElement
    fireEvent.change(select, { target: { value: '0' } })
    await screen.findByRole('alert')
    expect(select.value).toBe('70')
    expect(select.disabled).toBe(false)
  })

  it('select do auto-compact carrega o limiar e faz PUT ao trocar', async () => {
    const calls: Array<[string, RequestInit | undefined]> = []
    vi.mocked(globalThis.fetch).mockImplementation((async (u: string, init?: RequestInit) => {
      calls.push([String(u), init])
      return jsonFor(String(u))
    }) as never)
    render(<SessionControls session={sess()} />)
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    const select = await screen.findByTestId('auto-compact-select') as HTMLSelectElement
    expect(select.value).toBe('70')
    fireEvent.change(select, { target: { value: '80' } })
    await vi.waitFor(() => {
      const put = calls.find(([u, i]) => u.includes('/api/auto-compact') && i?.method === 'PUT')
      expect(put).toBeTruthy()
      expect(JSON.parse(String(put![1]!.body))).toEqual({ pct: 80 })
    })
  })
})

describe('licenças: aviso, rótulo e prazo', () => {
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } })
  const calls: Array<[string, RequestInit | undefined]> = []
  beforeEach(() => {
    calls.length = 0
    vi.mocked(globalThis.fetch).mockImplementation((async (u: string, init?: RequestInit) => {
      calls.push([String(u), init])
      if (String(u).includes('/api/permission-timeout')) return json({ minutes: init?.method === 'PUT' ? JSON.parse(String(init.body)).minutes : 15 })
      if (String(u).includes('/api/auto-compact')) return json({ pct: 70 })
      return json({})
    }) as never)
  })

  it('fora do bypass, o aviso traz o prazo atual', async () => {
    render(<SessionControls session={sess({ permissionMode: 'default' })} />)
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    expect(await screen.findByText('Fora do bypass, o agente pede licença aqui no chat; sem resposta em 15 min, nega sozinho.')).toBeTruthy()
  })

  it('o modo default aparece como Perguntar', () => {
    render(<SessionControls session={sess()} />)
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    expect(screen.getByText('Perguntar')).toBeTruthy()
    expect(screen.queryByText('Manual')).toBeNull()
  })

  it('admin vê o campo do prazo e salvar faz PUT', async () => {
    useStore.setState({ me: { isAdmin: true } as never })
    render(<SessionControls session={sess()} />)
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    const input = await screen.findByTestId('permission-timeout-input') as HTMLInputElement
    expect(screen.getByText('Prazo das licenças (min)')).toBeTruthy()
    await vi.waitFor(() => expect(input.value).toBe('15'))
    fireEvent.change(input, { target: { value: '30' } })
    fireEvent.click(screen.getByTestId('permission-timeout-save'))
    await vi.waitFor(() => {
      const put = calls.find(([u, i]) => u.includes('/api/permission-timeout') && i?.method === 'PUT')
      expect(put).toBeTruthy()
      expect(JSON.parse(String(put![1]!.body))).toEqual({ minutes: 30 })
    })
  })

  it('não admin não vê o campo do prazo', () => {
    useStore.setState({ me: { isAdmin: false } as never })
    render(<SessionControls session={sess()} />)
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    expect(screen.queryByTestId('permission-timeout-input')).toBeNull()
    useStore.setState({ me: null as never })
  })

  it('troca recusada por processo em segundo plano mostra a mensagem e mantém o modo', async () => {
    const msg = 'pare os processos em segundo plano ou espere que terminem para passar a pedir licença'
    vi.mocked(globalThis.fetch).mockImplementation((async (u: string) =>
      String(u).includes('/options') ? json({ error: msg, code: 'session_has_background' }, 409) : json({ pct: 70, minutes: 15 })) as never)
    render(<SessionControls session={sess()} />)
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    fireEvent.click(screen.getByText('Perguntar'))
    expect(await screen.findByText(new RegExp(msg))).toBeTruthy()
    const active = document.querySelector('.sess-pop__item.active .sess-pill__dot')?.parentElement
    expect(active?.textContent).toContain('Pular permissões')
  })
})

describe('faixas do aviso de contexto no ⚙', () => {
  const PADRAO = { steps: [200000, 400000, 600000] }
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } })
  const calls: Array<[string, RequestInit | undefined]> = []
  let putReply: (body: { steps: number[] }) => Response
  const puts = () => calls.filter(([u, i]) => u.includes('/api/context-alert') && i?.method === 'PUT')
  const abrir = () => {
    render(<SessionControls session={sess()} />)
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    return screen.getByTestId('ctx-steps-input') as HTMLInputElement
  }
  beforeEach(() => {
    calls.length = 0
    putReply = (body) => json(body)
    useStore.getState().setContextAlert(PADRAO)
    vi.mocked(globalThis.fetch).mockImplementation((async (u: string, init?: RequestInit) => {
      calls.push([String(u), init])
      if (String(u).includes('/api/context-alert') && init?.method === 'PUT') return putReply(JSON.parse(String(init.body)))
      return json({ pct: 0, minutes: 15 })
    }) as never)
  })
  afterEach(() => useStore.getState().setContextAlert(PADRAO))

  it('admin vê o campo "Avisar a cada" com as faixas do store', () => {
    const input = abrir()
    expect(screen.getByText('Avisar a cada')).toBeTruthy()
    expect(input.value).toBe('200k, 400k, 600k')
    expect((screen.getByTestId('ctx-steps-save') as HTMLButtonElement).disabled).toBe(true)
  })

  it('Enter salva: PUT com as faixas lidas e o store fica com a resposta', async () => {
    putReply = () => json({ steps: [150000, 300000, 1000000] })
    const input = abrir()
    fireEvent.change(input, { target: { value: '1M, 150k, 300k' } })
    expect(puts()).toHaveLength(0)
    fireEvent.keyDown(input, { key: 'Enter' })
    await vi.waitFor(() => {
      expect(JSON.parse(String(puts()[0]![1]!.body))).toEqual({ steps: [150000, 300000, 1000000] })
      expect(useStore.getState().contextAlert).toEqual({ steps: [150000, 300000, 1000000] })
    })
    expect(input.value).toBe('150k, 300k, 1M')
  })

  it('o botão Salvar também salva; vazio desliga', async () => {
    const input = abrir()
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(screen.getByTestId('ctx-steps-save'))
    await vi.waitFor(() => {
      expect(JSON.parse(String(puts()[0]![1]!.body))).toEqual({ steps: [] })
      expect(useStore.getState().contextAlert).toEqual({ steps: [] })
    })
  })

  it('formato inválido mostra o erro ali e não faz PUT; editar apaga o erro', async () => {
    const input = abrir()
    fireEvent.change(input, { target: { value: '200x, 400k' } })
    expect(screen.queryByTestId('ctx-steps-error')).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByTestId('ctx-steps-error').textContent).toContain('200k, 400k, 1M')
    fireEvent.click(screen.getByTestId('ctx-steps-save'))
    expect(puts()).toHaveLength(0)
    fireEvent.change(input, { target: { value: '200k, 400k' } })
    expect(screen.queryByTestId('ctx-steps-error')).toBeNull()
    expect(useStore.getState().contextAlert).toEqual(PADRAO)
  })

  it('PUT recusado mostra o erro e mantém as faixas', async () => {
    putReply = () => json({ error: 'steps inválido', code: 'context_alert_invalid' }, 400)
    const input = abrir()
    fireEvent.change(input, { target: { value: '100k' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByText(/Use até 6 valores/)
    expect(useStore.getState().contextAlert).toEqual(PADRAO)
  })

  it('não admin não vê o campo', () => {
    useStore.setState({ me: { isAdmin: false } as never })
    render(<SessionControls session={sess()} />)
    fireEvent.click(screen.getByTestId('session-controls-pill'))
    expect(screen.queryByTestId('ctx-steps-input')).toBeNull()
    useStore.setState({ me: null as never })
  })
})

it('o que vale para todos os terminais fica dobrado, rotulado e só para quem administra', () => {
  useStore.setState({ me: { setupRequired: false, id: 1, username: 'u', isAdmin: true } })
  const view = render(<SessionControls session={sess()} />)
  fireEvent.click(screen.getByTestId('session-controls-pill'))
  const all = screen.getByText('Todos os terminais').closest('details')!
  expect(all.open).toBe(false)
  expect(all.querySelector('[data-testid=permission-timeout-input]')).toBeTruthy()
  // O que é desta aba não mora ali.
  expect(all.textContent).not.toContain('Iniciar com o Claudinei')
  view.unmount()
  useStore.setState({ me: { setupRequired: false, id: 2, username: 'v', isAdmin: false, projectIds: [1] } })
  render(<SessionControls session={sess()} />)
  fireEvent.click(screen.getByTestId('session-controls-pill'))
  expect(screen.queryByText('Todos os terminais')).toBeNull()
  expect(screen.getByText('Este terminal')).toBeTruthy()
})

it('mostra o modelo configurado fora do catálogo sem oferecê-lo como alternativa', () => {
  useStore.setState({ engines: [{ ...CODEX, catalogConfirmed: true, configuredIssue: { model: 'removed-cli', reason: 'not_listed' } }] })
  renderWithWs(sess({ engine: 'codex', model: null }))
  fireEvent.click(screen.getByTestId('session-controls-pill'))
  expect(screen.getByText(/removed-cli.*indisponível.*catálogo/i).closest('.sess-pop__item')).toBeNull()
})

it('mostra só os modelos ACP anunciados pela sessão e deixa trocar sem alterar a vizinha',async()=>{
  useStore.setState({engines:[CLAUDE,{...CODEX,id:'copilot',acp:true,models:[''],efforts:[],contextManagement:false}]})
  renderWithWs(sess({engine:'copilot',acpModels:['local','modelo-extra'],model:'local'}))
  fireEvent.click(screen.getByTestId('session-controls-pill'))
  fireEvent.click(screen.getByText('modelo-extra'))
  expect(vi.mocked(fetch).mock.calls.some(([url,opts])=>String(url).includes('/s1/')&&String(opts?.body).includes('modelo-extra'))).toBe(true)
  expect(screen.queryByTestId('compact-now')).toBeNull()
})

it('explica a fila e oculta o repouso quando o agente não sabe retomar',()=>{
  useStore.setState({engines:[{...CLAUDE,id:'copilot',acp:true,chat:{rest:true,steerReceipt:false},label:'Copilot',midTurnInput:false}]})
  const acpOptions={version:'1',commands:[],efforts:[],modes:[],extra:[],steer:false,image:false,resume:false}
  renderWithWs(sess({engine:'copilot',acpOptions}))
  fireEvent.click(screen.getByTestId('session-controls-pill'))
  expect(screen.queryByRole('button',{name:/Colocar Copilot em repouso/})).toBeNull()
  expect(screen.getByText(/mensagens vão para a fila/i)).toBeTruthy()
  expect(screen.getByText(/não consegue retomar/i)).toBeTruthy()
})

it('explica a ausência de cartões interativos pelo recurso declarado',()=>{
  useStore.setState({engines:[{...CODEX,id:'outro',chat:{rest:true,steerReceipt:true,interactive:false}}]})
  renderWithWs(sess({engine:'outro'}))
  fireEvent.click(screen.getByTestId('session-controls-pill'))
  expect(screen.getByText(/responda na conversa/i)).toBeTruthy()
})
