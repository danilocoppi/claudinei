import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, screen, fireEvent, act, waitFor } from '@testing-library/react'
// A conversa é uma lista virtual: sem medidas fixas, o jsdom não montaria nada.
import { renderComJanela as render } from './viewport'
import { ChatView } from '../components/ChatView'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import type { EngineMeta, SessionInfo, ClaudeEvent, PendingPermission } from '../types'

const sess = (localId: string, overrides: Partial<SessionInfo> = {}): SessionInfo =>
  ({ localId, projectId: 1, status: 'needs_attention', engineSessionId: 'c', updatedAt: 'x', engine: 'claude', ...overrides })

const jsonResponse = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
/** Página do histórico no formato da rota: `{ events, before, atStart }`. */
const pagina = (events: ClaudeEvent[]) => ({ events, before: 0, atStart: true })
/** Resposta padrão: o histórico vem como página; o resto, lista vazia. */
const vazio = (url: unknown) => jsonResponse(String(url).includes('/history') ? pagina([]) : [])

const CLAUDE: EngineMeta = {
  id: 'claude', label: 'Claude Code', icon: 'claude',
  models: ['', 'fable', 'opus', 'sonnet', 'haiku'], efforts: ['auto', 'low', 'medium', 'high', 'xhigh', 'max', 'ultracode'],
  permissions: ['bypassPermissions', 'default', 'auto', 'acceptEdits', 'plan'], slashSource: 'protocol', slashCommands: [],
  midTurnInput: true,
}
const CODEX: EngineMeta = {
  id: 'codex', label: 'Codex', icon: '◆',
  models: ['', 'gpt-5.6-sol'], efforts: ['low', 'medium', 'high', 'xhigh'], permissions: [],
  slashSource: 'curated', slashCommands: ['model', 'approvals', 'init', 'compact', 'review', 'diff', 'mcp', 'undo'],
  midTurnInput: true,
}

beforeEach(() => {
  window.HTMLElement.prototype.scrollIntoView = vi.fn()
  useStore.setState({
    // As abas seguem a lista de motores do terminal: aqui ela tem os dois.
    projects: [{ id: 1, name: 'P', path: '/tmp', color: '#fff', icon: '📁', engines: ['claude', 'codex'] }],
    terminalStates: {},
    sessions: { a: sess('a'), b: sess('b') },
    chat: { a: [], b: [] },
    unread: {},
    streaming: {},
    historyLoadedFor: {},
    view: 'chat',
    activeLocalId: 'a',
    engines: [CLAUDE, CODEX],
  })
})

afterEach(() => cleanup())

it('só marca a conclusão como lida quando a tarefa acabou e o chat está visível', () => {
  const send = vi.fn()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  try {
    useStore.setState({ sessions: { a: sess('a', { backgroundOnly: true, backgroundTasks: [
      { id: 'deploy', taskType: 'local_bash', description: 'Deploy', type: '', prompt: '' },
    ] }) } })
    render(<WsContext.Provider value={{ send }}><ChatView /></WsContext.Provider>)
    expect(send).not.toHaveBeenCalled()
    hidden.mockReturnValue(true)
    act(() => useStore.setState({ sessions: { a: sess('a') } }))
    expect(send).not.toHaveBeenCalled()
    hidden.mockReturnValue(false)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'mark_read', localId: 'a' })
  } finally {
    hidden.mockRestore()
    spy.mockRestore()
  }
})

it('troca entre duas sessões needs_attention envia mark_read para a segunda', async () => {
  const send = vi.fn()
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  const { rerender } = render(
    <WsContext.Provider value={{ send }}><ChatView /></WsContext.Provider>,
  )
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'mark_read', localId: 'a' }))
  useStore.setState({ activeLocalId: 'b' })
  rerender(<WsContext.Provider value={{ send }}><ChatView /></WsContext.Provider>)
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'mark_read', localId: 'b' }))
  spy.mockRestore()
})

it('mostra "Terminal Raw" quando idle e ao clicar abre a view de terminal', async () => {
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  useStore.setState({ sessions: { a: sess('a', { status: 'idle' }) }, activeLocalId: 'a', view: 'chat' })
  render(<ChatView />)
  fireEvent.click(await screen.findByRole('button', { name: /Terminal Raw/i }))
  await vi.waitFor(() => expect(useStore.getState().view).toBe('terminal'))
  expect(useStore.getState().activeLocalId).toBe('a')
  spy.mockRestore()
})

it('durante working o botão "Terminal Raw" fica habilitado mas abre um diálogo de confirmação em vez de ir direto', async () => {
  useStore.setState({ sessions: { a: sess('a', { status: 'working' }), b: sess('b') } })
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)
  const btn = screen.getByRole('button', { name: /Terminal Raw/i }) as HTMLButtonElement
  expect(btn.disabled).toBe(false)
  fireEvent.click(btn)
  expect(screen.getByText('O turno em andamento será interrompido para abrir esta conversa no terminal.')).toBeTruthy()
  expect(useStore.getState().view).toBe('chat')
  spy.mockRestore()
})

it('durante working o campo NÃO fica desabilitado (adendo/enfileirar) e o Enviar dispara', async () => {
  useStore.setState({ sessions: { a: sess('a', { status: 'working' }) }, activeLocalId: 'a', view: 'chat' })
  const send = vi.fn()
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  render(<WsContext.Provider value={{ send }}><ChatView /></WsContext.Provider>)
  const ta = screen.getByPlaceholderText(/Enter põe na fila|Mensagem para o Claude/) as HTMLTextAreaElement
  expect(ta.disabled).toBe(false)
  fireEvent.change(ta, { target: { value: 'adendo no meio' } })
  // Trabalhando, o Enter puro põe na fila; a combinação de enviar entra no turno atual.
  fireEvent.keyDown(ta, { key: 'Enter', code: 'Enter', ctrlKey: true })
  expect(send).toHaveBeenCalledWith({ type: 'send_message', localId: 'a', text: 'adendo no meio' })
  spy.mockRestore()
})

it('sessão parada (stopped) mantém o campo desabilitado', () => {
  useStore.setState({ sessions: { a: sess('a', { status: 'stopped' }) }, activeLocalId: 'a', view: 'chat' })
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)
  const ta = screen.queryByPlaceholderText(/Mensagem para o Claude|Enter põe na fila/) as HTMLTextAreaElement | null
  if (ta) expect(ta.disabled).toBe(true)
  spy.mockRestore()
})

it('quando status é in_terminal, mostra o aviso e esconde a entrada de mensagem', async () => {
  useStore.setState({ sessions: { a: sess('a', { status: 'in_terminal' }), b: sess('b') } })
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)

  expect(await screen.findByText(/aberta no terminal/)).toBeTruthy()
  expect(screen.queryByPlaceholderText('Mensagem para o Claude Code…')).toBeNull()
  expect(screen.queryByText('Enviar')).toBeNull()
  const btn = screen.getByRole('button', { name: /Terminal Raw/i }) as HTMLButtonElement
  expect(btn.disabled).toBe(true)
  expect(btn.title).toBe('Disponível quando a sessão estiver ativa.')
  spy.mockRestore()
})

describe('D4: carrega conversa anterior ao abrir/retomar sessão', () => {
  const events: ClaudeEvent[] = [
    { kind: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'oi, sou eu de volta' }] }, raw: {} },
  ]

  it('carrega histórico quando a sessão ativa tem engineSessionId e o chat está vazio', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      if (String(url).includes('/history')) return Promise.resolve(jsonResponse(pagina(events)))
      return Promise.resolve(jsonResponse([]))
    })
    render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)

    expect(await screen.findByText('oi, sou eu de volta')).toBeTruthy()
    expect(spy.mock.calls.some((c) => c[0] === '/api/sessions/a/history')).toBe(true)
    expect(useStore.getState().historyLoadedFor['a']).toBe('c')
    spy.mockRestore()
  })

  it('recarrega o histórico quando o engineSessionId muda (retomada)', async () => {
    useStore.setState({
      chat: { a: [{ kind: 'assistant_text', text: 'texto antigo, de outra sessão' }] },
      historyLoadedFor: { a: 'c' },
    })
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      if (String(url).includes('/history')) return Promise.resolve(jsonResponse(pagina(events)))
      return Promise.resolve(jsonResponse([]))
    })
    const { rerender } = render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)

    // ainda não deve recarregar: mesmo engineSessionId já carregado
    await new Promise((r) => setTimeout(r, 0))
    expect(spy.mock.calls.some((c) => c[0] === '/api/sessions/a/history')).toBe(false)

    useStore.setState({ sessions: { a: sess('a', { engineSessionId: 'c2' }), b: sess('b') } })
    rerender(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)

    expect(await screen.findByText('oi, sou eu de volta')).toBeTruthy()
    expect(useStore.getState().historyLoadedFor['a']).toBe('c2')
    spy.mockRestore()
  })
})

describe('item 20: preview de streaming token-a-token (efêmero, fora do chat[])', () => {
  it('mostra o texto parcial de streaming[activeLocalId] quando presente', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
    useStore.setState({ streaming: { a: 'respondendo aos pouc' } })
    render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)

    expect(await screen.findByText(/respondendo aos pouc/)).toBeTruthy()
    spy.mockRestore()
  })

  it('não mostra nada quando streaming[activeLocalId] está vazio ou ausente', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
    render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)
    await new Promise((r) => setTimeout(r, 0))

    expect(screen.queryByTestId('streaming-preview')).toBeNull()
    spy.mockRestore()
  })

  it('some quando streaming[activeLocalId] é limpo (turno terminou)', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
    useStore.setState({ streaming: { a: 'meio caminho' } })
    render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)
    expect(await screen.findByText(/meio caminho/)).toBeTruthy()

    useStore.setState({ streaming: { a: '' } })
    await vi.waitFor(() => expect(screen.queryByTestId('streaming-preview')).toBeNull())
    spy.mockRestore()
  })
})

it('sessão nova em starting (sem engineSessionId) busca e mostra o preview da conversa anterior', async () => {
  const previewEvents: ClaudeEvent[] = [
    { kind: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'conversa anterior da pasta' }] }, raw: {} },
  ]
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(jsonResponse(pagina(previewEvents))))
  useStore.setState({
    sessions: { a: sess('a', { status: 'starting', engineSessionId: null }) },
    activeLocalId: 'a', view: 'chat',
  })
  render(<ChatView />)
  expect(await screen.findByText(/conversa anterior da pasta/)).toBeTruthy()
  expect(spy).toHaveBeenCalledWith('/api/sessions/a/history', expect.anything())
  spy.mockRestore()
})

it('sessão vinda do terminal SEM id (stopped) busca o preview — o TUI conversou sem o Claudinei capturar o id', async () => {
  const previewEvents: ClaudeEvent[] = [
    { kind: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'conversa do terminal' }] }, raw: {} },
  ]
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(jsonResponse(pagina(previewEvents))))
  useStore.setState({
    sessions: { a: sess('a', { status: 'stopped', engineSessionId: null, engine: 'opencode' }) },
    activeLocalId: 'a', view: 'chat',
  })
  render(<ChatView />)
  expect(await screen.findByText(/conversa do terminal/)).toBeTruthy()
  expect(spy).toHaveBeenCalledWith('/api/sessions/a/history', expect.anything())
  spy.mockRestore()
})

it('volta do terminal com o MESMO engineSessionId rebusca o histórico (OpenCode continua no mesmo id)', async () => {
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  useStore.setState({
    sessions: { a: sess('a', { status: 'in_terminal', engineSessionId: 'c', engine: 'opencode' }) },
    historyLoadedFor: { a: 'c' }, // já carregado ANTES de abrir o terminal
    activeLocalId: 'a', view: 'chat',
  })
  render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)
  await new Promise((r) => setTimeout(r, 0))
  expect(spy).not.toHaveBeenCalledWith('/api/sessions/a/history', expect.anything())
  // terminal fecha: mesmo id, status mudou — o store invalida e o ChatView rebusca
  act(() => {
    useStore.getState().applyWsMessage({ type: 'session_status', localId: 'a', status: 'stopped', engineSessionId: 'c' })
  })
  await vi.waitFor(() => expect(spy).toHaveBeenCalledWith('/api/sessions/a/history', expect.anything()))
  spy.mockRestore()
})

describe('abas de engine no header (engine-tabs)', () => {
  it('mostra uma aba por engine registrada; a aba da engine da sessão aberta fica ativa', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
    render(<ChatView />)
    await vi.waitFor(() => expect(screen.getByRole('tab', { name: /Claude Code/ })).toBeTruthy())
    const tabs = document.querySelectorAll('.engine-tab')
    expect(tabs.length).toBe(2)
    const claudeTab = Array.from(tabs).find((el) => el.textContent?.includes('Claude Code'))!
    const codexTab = Array.from(tabs).find((el) => el.textContent?.includes('Codex'))!
    expect(claudeTab.className).toContain('active')
    expect(codexTab.className).not.toContain('active')
    // sessão 'a' (aberta) está needs_attention; a engine Codex não tem sessão no projeto
    expect(claudeTab.querySelector('.engine-tab__status')?.textContent).toBe('Sua vez')
    expect(codexTab.querySelector('.engine-tab__status')?.textContent).toBe('sem sessão')
    spy.mockRestore()
  })

  it('sessão Codex aberta ativa a aba Codex, não a Claude', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
    useStore.setState({ sessions: { a: sess('a', { engine: 'codex' }), b: sess('b') } })
    render(<ChatView />)
    await vi.waitFor(() => expect(screen.getByRole('tab', { name: /Codex/ })).toBeTruthy())
    const tabs = document.querySelectorAll('.engine-tab')
    const claudeTab = Array.from(tabs).find((el) => el.textContent?.includes('Claude Code'))!
    const codexTab = Array.from(tabs).find((el) => el.textContent?.includes('Codex'))!
    expect(codexTab.className).toContain('active')
    expect(claudeTab.className).not.toContain('active')
    spy.mockRestore()
  })

  it('clicar numa aba com sessão viva abre aquela sessão (openSession)', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
    useStore.setState({
      sessions: {
        a: sess('a', { engine: 'claude' }),
        c: sess('c', { engine: 'codex', status: 'idle' }),
      },
    })
    render(<ChatView />)
    const codexTab = await screen.findByText('Codex')
    fireEvent.click(codexTab.closest('.engine-tab__main')!)
    await vi.waitFor(() => expect(useStore.getState().activeLocalId).toBe('c'))
    spy.mockRestore()
  })

  it('▶ numa engine sem sessão inicia uma sessão nova com essa engine e a abre', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      const u = String(url)
      if (u.includes('/history')) return Promise.resolve(jsonResponse(pagina([])))
      if (u === '/api/projects/1/sessions') {
        expect(JSON.parse((init as RequestInit).body as string)).toEqual({ engine: 'codex' })
        return Promise.resolve(jsonResponse({ localId: 'novo-codex', projectId: 1, status: 'starting', engineSessionId: null, updatedAt: 'x', engine: 'codex' }))
      }
      return Promise.resolve(jsonResponse([]))
    })
    render(<ChatView />)
    const codexTab = (await screen.findByText('Codex')).closest('.engine-tab')!
    fireEvent.click(codexTab.querySelector('.engine-tab__play')!)
    await vi.waitFor(() => expect(useStore.getState().activeLocalId).toBe('novo-codex'))
    spy.mockRestore()
  })

  it('▶ numa engine com sessão stopped/dead revive essa sessão em vez de iniciar outra', async () => {
    useStore.setState({
      sessions: {
        a: sess('a', { engine: 'claude' }),
        c: sess('c', { engine: 'codex', status: 'stopped' }),
      },
    })
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      const u = String(url)
      if (u.includes('/history')) return Promise.resolve(jsonResponse(pagina([])))
      if (u === '/api/sessions/c/revive') return Promise.resolve(jsonResponse({ localId: 'c', projectId: 1, status: 'starting', engineSessionId: null, updatedAt: 'x', engine: 'codex' }))
      return Promise.resolve(jsonResponse([]))
    })
    render(<ChatView />)
    const codexTab = (await screen.findByText('Codex')).closest('.engine-tab')!
    fireEvent.click(codexTab.querySelector('.engine-tab__play')!)
    await vi.waitFor(() => expect(spy).toHaveBeenCalledWith('/api/sessions/c/revive', expect.objectContaining({ method: 'POST' })))
    await vi.waitFor(() => expect(useStore.getState().activeLocalId).toBe('c'))
    spy.mockRestore()
  })
})

describe('placeholder engine-aware do input (SP-C Task 7)', () => {
  it('sessão Claude mostra "Mensagem para o Claude Code…"', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
    useStore.setState({ sessions: { a: sess('a', { status: 'idle' }), b: sess('b') } })
    render(<ChatView />)
    expect(await screen.findByPlaceholderText('Mensagem para o Claude Code… (arraste ou cole arquivos)')).toBeTruthy()
    spy.mockRestore()
  })

  it('sessão Codex mostra "Mensagem para o Codex…"', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
    useStore.setState({ sessions: { a: sess('a', { status: 'idle', engine: 'codex' }), b: sess('b') } })
    render(<ChatView />)
    expect(await screen.findByPlaceholderText('Mensagem para o Codex… (arraste ou cole arquivos)')).toBeTruthy()
    spy.mockRestore()
  })
})

it('1ª mensagem otimista NÃO some quando o init chega com o transcript ainda vazio (corrida)', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  useStore.setState({
    sessions: { a: sess('a', { status: 'starting', engineSessionId: null }) },
    chat: { a: [{ kind: 'user_text', text: 'primeira mensagem' }] },
    historyLoadedFor: { a: '(preview)' },
    activeLocalId: 'a',
  })
  render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)
  // init chega: engineSessionId setado, status vira working — mas o transcript da
  // engine ainda não gravou a mensagem (fetchHistory devolve []).
  act(() => {
    useStore.setState((s) => ({ sessions: { a: { ...s.sessions.a, status: 'working', engineSessionId: 'real-1' } as SessionInfo } }))
  })
  await waitFor(() => expect(useStore.getState().historyLoadedFor.a).toBe('real-1'))
  // a mensagem otimista sobreviveu (a re-busca vazia NÃO encolheu a conversa)
  expect(useStore.getState().chat.a.some((i) => i.kind === 'user_text' && (i as { text: string }).text === 'primeira mensagem')).toBe(true)
})

it('I9: rascunho do input NÃO vaza ao trocar de sessão (key remonta o ChatInput)', async () => {
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  useStore.setState({ sessions: { a: sess('a', { status: 'idle' }), b: sess('b', { status: 'idle' }) } })
  const { rerender } = render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)
  const ta = (await screen.findByPlaceholderText(/Mensagem para o Claude Code/)) as HTMLTextAreaElement
  fireEvent.change(ta, { target: { value: 'rascunho da sessão a' } })
  expect(ta.value).toBe('rascunho da sessão a')

  useStore.setState({ activeLocalId: 'b' })
  rerender(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)
  const ta2 = (await screen.findByPlaceholderText(/Mensagem para o Claude Code/)) as HTMLTextAreaElement
  expect(ta2.value).toBe('') // sessão b começa limpa; nada para enviar na sessão errada
  spy.mockRestore()
})

it('M15: falha do fetchHistory não marca como carregado (retry possível) e não estoura unhandled rejection', async () => {
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
    if (String(url).includes('/history')) return Promise.reject(new Error('rede caiu'))
    return Promise.resolve(jsonResponse([]))
  })
  render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)
  await vi.waitFor(() => expect(spy.mock.calls.some((c) => c[0] === '/api/sessions/a/history')).toBe(true))
  await new Promise((r) => setTimeout(r, 0))
  // NÃO marcado como carregado: o próximo disparo do efeito rebusca
  expect(useStore.getState().historyLoadedFor['a']).toBeUndefined()
  expect(errSpy).toHaveBeenCalled() // a falha foi logada, não engolida nem estourada
  spy.mockRestore()
  errSpy.mockRestore()
})

it('engine com CLI não instalada: aba mostra "não instalada" e NÃO oferece o ▶', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  useStore.setState({
    engines: [CLAUDE, { ...CODEX, available: false, installHint: 'npm install -g @openai/codex' }],
    sessions: { a: sess('a', { status: 'idle' }) }, // só claude vivo
    activeLocalId: 'a',
    // Listada mas não instalada não ganha aba sozinha (motores por terminal); o
    // aviso de trabalho interrompido é um dos casos em que ela aparece assim.
    terminalStates: { '1:codex': { projectId: 1, engine: 'codex', autostart: false, autoResume: false, interruption: { at: 'x', reason: 'off' }, autoResumeLimit: false, usageLimit: null, taskResults: [], taskResultsHeld: false, wakeRequests: [], goal: null } },
  })
  render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)
  const badge = await screen.findByText('não instalada')
  expect(badge).toBeTruthy()
  expect(badge.getAttribute('title')).toContain('npm install -g @openai/codex')
  // nenhum botão de iniciar o Codex
  expect(screen.queryByTitle('Iniciar Codex')).toBeNull()
})

const PENDING = { toolUseId: 'toolu_q_1', questions: [
  { question: 'Qual cor você prefere?', header: 'Cor', multiSelect: false, options: [{ label: 'Azul', description: 'Cor azul' }] },
] }

it('pergunta pendente: o painel aparece acima da caixa e o placeholder muda', async () => {
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  useStore.setState({ sessions: { a: sess('a', { status: 'working', pendingQuestion: PENDING }) }, activeLocalId: 'a', view: 'chat' })
  render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)
  expect(screen.getByTestId('question-panel')).toBeTruthy()
  expect(screen.getByText('Qual cor você prefere?')).toBeTruthy()
  expect(screen.getByPlaceholderText(/responda acima/i)).toBeTruthy()
  spy.mockRestore()
})

it('sem pergunta pendente não há painel, e o placeholder de working continua o de sempre', async () => {
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  useStore.setState({ sessions: { a: sess('a', { status: 'working' }) }, activeLocalId: 'a', view: 'chat' })
  render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)
  expect(screen.queryByTestId('question-panel')).toBeNull()
  expect(screen.getByPlaceholderText(/Enter põe na fila/i)).toBeTruthy()
  spy.mockRestore()
})

const PERM = (requestId: string, createdAt: number, command: string): PendingPermission => ({
  requestId, toolUseId: `toolu_${requestId}`, toolName: 'Bash', input: { command }, rules: [],
  createdAt, expiresAt: createdAt + 15 * 60_000,
})

it('licenças pendentes: os cartões se empilham do mais antigo ao mais novo, e o placeholder muda', async () => {
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  // O mais novo chega primeiro na lista: a ordem na tela é a do createdAt.
  const pendingPermissions = [PERM('novo', Date.now(), 'echo segundo'), PERM('velho', Date.now() - 60_000, 'echo primeiro')]
  useStore.setState({ sessions: { a: sess('a', { status: 'working', pendingPermissions }) }, activeLocalId: 'a', view: 'chat' })
  render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)
  const cards = screen.getAllByTestId('permission-card')
  expect(cards.map((c) => c.querySelector('pre code')?.textContent)).toEqual(['echo primeiro', 'echo segundo'])
  expect(screen.getByPlaceholderText(/esperando a sua licença/i)).toBeTruthy()
  spy.mockRestore()
})

it('licença pendente com o terminal em in_terminal: sem cartão', async () => {
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  useStore.setState({ sessions: { a: sess('a', { status: 'in_terminal', pendingPermissions: [PERM('r', Date.now(), 'ls')] }) }, activeLocalId: 'a', view: 'chat' })
  render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)
  expect(screen.queryByTestId('permission-card')).toBeNull()
  spy.mockRestore()
})

/**
 * Compactação em curso: no terminal a CLI mostra "Compacting conversation…" com o
 * tempo correndo; aqui os três pontinhos genéricos dão lugar a uma linha no estilo
 * das ações, com o mesmo relógio — não há porcentagem em lugar nenhum, só estado
 * e tempo decorrido.
 */
it('compactando: a linha "Compactando o contexto…" com o tempo toma o lugar dos três pontinhos', async () => {
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  useStore.setState({ sessions: { a: sess('a', { status: 'working', compactingSince: Date.now() - 14_000 }) }, activeLocalId: 'a', view: 'chat' })
  render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)
  const linha = screen.getByTestId('compacting-indicator')
  expect(linha.textContent).toMatch(/Compactando o contexto…/)
  expect(linha.textContent).toMatch(/14s/)
  expect(screen.queryByTestId('typing-indicator')).toBeNull()
  spy.mockRestore()
})

it('sem compactação, os três pontinhos continuam como sempre', async () => {
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  useStore.setState({ sessions: { a: sess('a', { status: 'working' }) }, activeLocalId: 'a', view: 'chat' })
  render(<WsContext.Provider value={{ send: vi.fn() }}><ChatView /></WsContext.Provider>)
  expect(screen.getByTestId('typing-indicator')).toBeTruthy()
  expect(screen.queryByTestId('compacting-indicator')).toBeNull()
  spy.mockRestore()
})

// Duas entradas da sidebar podem apontar para a mesma pasta: o nome do terminal
// deixa de ser suficiente para o operador saber onde está.
it('mostra o indicador quando outro terminal aponta para a mesma pasta', async () => {
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  useStore.setState({ projects: [
    { id: 1, name: 'P', path: '/tmp/juntos', color: '#fff', icon: '📁' },
    { id: 2, name: 'Vizinho', path: '/tmp/juntos', color: '#fff', icon: '📁' },
  ] })
  render(<ChatView />)
  expect(await screen.findByTestId('shared-path')).toBeTruthy()
  spy.mockRestore()
})

it('pasta com um terminal só não mostra indicador', async () => {
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
  render(<ChatView />) // o beforeEach deixa um projeto só
  await screen.findByText('P')
  expect(screen.queryByTestId('shared-path')).toBeNull()
  spy.mockRestore()
})

describe('selo "ramo de" no cabeçalho', () => {
  /** 14:05 na hora local, em ISO (o `forkedCutAt` do servidor). */
  const corte = new Date(2026, 10, 21, 14, 5).toISOString()

  it('cabeçalho do chat mostra "ramo de X · cópia até 14:05"', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
    useStore.setState({ projects: [
      { id: 1, name: 'P (ramo)', path: '/tmp', color: '#fff', icon: '📁', engines: ['claude', 'codex'], forkedFrom: 2, forkedCutAt: corte },
      { id: 2, name: 'Original', path: '/tmp', color: '#fff', icon: '📁' },
    ] })
    render(<ChatView />)
    const selo = await screen.findByText('ramo de Original · cópia até 14:05')
    expect(selo.className).toBe('chat-header__fork')
    expect(selo.closest('.chat-header__project')).toBeTruthy()
    spy.mockRestore()
  })

  it('sem o corte, só "ramo de X"', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
    useStore.setState({ projects: [
      { id: 1, name: 'P (ramo)', path: '/tmp', color: '#fff', icon: '📁', forkedFrom: 2, forkedCutAt: null },
      { id: 2, name: 'Original', path: '/tmp', color: '#fff', icon: '📁' },
    ] })
    render(<ChatView />)
    expect(await screen.findByText('ramo de Original')).toBeTruthy()
    spy.mockRestore()
  })

  it('com o original apagado (forkedFrom nulo), nada aparece', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => Promise.resolve(vazio(url)))
    useStore.setState({ projects: [
      { id: 1, name: 'P (ramo)', path: '/tmp', color: '#fff', icon: '📁', forkedFrom: null, forkedCutAt: corte },
    ] })
    render(<ChatView />)
    await screen.findByText('P (ramo)')
    expect(document.querySelector('.chat-header__fork')).toBeNull()
    expect(screen.queryByText(/ramo de/)).toBeNull()
    spy.mockRestore()
  })
})
