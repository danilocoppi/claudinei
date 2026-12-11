import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor, act } from '@testing-library/react'

// Só a fila é falsa.
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  addToQueue: vi.fn(),
}))

import { ChatInput } from '../components/ChatInput'
import { WsContext } from '../wsContext'
import { useStore, type FieldRequestInput } from '../store'
import { DEFAULT_APPEARANCE } from '../appearance'
import { addToQueue } from '../api'
import type { EngineMeta, OperatorQueue, SessionInfo } from '../types'

/**
 * Pedidos de fora para o campo (o menu do trecho selecionado): citar insere a
 * citação no campo; enviar manda o texto pelo mesmo caminho do Enter ou da
 * fila, sem tocar no rascunho.
 */

const CLAUDE: EngineMeta = {
  id: 'claude', label: 'Claude Code', icon: 'claude', models: [''], efforts: ['auto'],
  permissions: ['default'], slashSource: 'protocol', slashCommands: [], midTurnInput: true,
  contextManagement: true,
}
const KIMI: EngineMeta = {
  id: 'kimi', label: 'Kimi', icon: 'kimi', models: [''], efforts: ['auto'],
  permissions: [], slashSource: 'none', slashCommands: [],
}

const MIN = 60_000
/** Carimbo como o SQLite grava (UTC, sem fuso), `min` minutos atrás. */
const haMin = (min: number) => new Date(Date.now() - min * MIN).toISOString().slice(0, 19).replace('T', ' ')
const sess = (localId: string, engine: string, o: Partial<SessionInfo> = {}): SessionInfo => ({
  localId, projectId: 1, status: 'idle', engineSessionId: 'c', engine, updatedAt: haMin(1), ...o,
})
/** Parada há 90 min com contexto acima da primeira faixa: o aviso de cache frio pergunta. */
const fria = (o: Partial<SessionInfo> = {}) => sess('c1', 'claude', { turnEndedAt: haMin(90), contextTokens: 250_000, contextWindow: 1_000_000, ...o })
const fila = (engine: string, o: Partial<OperatorQueue> = {}): OperatorQueue =>
  ({ projectId: 1, engine, items: [], paused: false, pauseReason: null, ...o })

let enviadas: unknown[]
const ws = { send: (m: unknown) => enviadas.push(m) } as never
const enfileirar = vi.mocked(addToQueue)

beforeEach(() => {
  enviadas = []
  localStorage.clear()
  enfileirar.mockReset()
  enfileirar.mockImplementation(async (_projectId, engine, text, via) =>
    fila(engine, { items: [{ id: 7, text, createdAt: '2026-12-11 12:00:00', via }] }))
  useStore.setState({
    projects: [{ id: 1, name: 'Alpha', path: '/a', color: '#fff', icon: '📁' }],
    groups: [], sectors: [], schedules: [],
    sessions: { c1: sess('c1', 'claude'), k1: sess('k1', 'kimi') },
    chat: {}, unread: {}, streaming: {}, historyLoadedFor: {}, queues: {}, fieldRequests: {},
    view: 'chat', activeLocalId: 'c1', engines: [CLAUDE, KIMI], appearance: DEFAULT_APPEARANCE,
    me: { setupRequired: false, id: 1, username: 'u', isAdmin: true },
  })
  useStore.getState().setContextAlert({ steps: [200_000, 400_000, 600_000] })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const abrir = (localId = 'c1') =>
  render(<WsContext.Provider value={ws}><ChatInput key={localId} localId={localId} disabled={false} /></WsContext.Provider>)
const campo = () => screen.getByRole('textbox') as HTMLTextAreaElement
const digitar = (texto: string) => fireEvent.change(campo(), { target: { value: texto } })
const pedir = (req: FieldRequestInput, localId = 'c1') => act(() => useStore.getState().requestField(localId, req))
const trabalhando = (localId: string) =>
  useStore.setState((s) => ({ sessions: { ...s.sessions, [localId]: { ...s.sessions[localId], status: 'working' } } }))
const balões = (localId = 'c1') =>
  (useStore.getState().chat[localId] ?? []).filter((i) => i.kind === 'user_text').map((i) => (i as { text: string }).text)
const faixa = () => screen.queryByTestId('cold-alert')

describe('citar no campo', () => {
  it('campo vazio: a citação e uma linha em branco; nada é enviado', () => {
    abrir()
    pedir({ kind: 'quote', text: 'linha um\nlinha dois' })
    expect(campo().value).toBe('> linha um\n> linha dois\n\n')
    expect(enviadas).toEqual([])
    expect(enfileirar).not.toHaveBeenCalled()
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
  })

  it('com rascunho: a citação vai depois, separada por uma linha em branco', () => {
    abrir()
    digitar('oi')
    pedir({ kind: 'quote', text: 'trecho' })
    expect(campo().value).toBe('oi\n\n> trecho\n\n')
    expect(enviadas).toEqual([])
  })

  it('o cursor vai para o fim do campo, com foco', async () => {
    abrir()
    digitar('oi')
    pedir({ kind: 'quote', text: 'trecho' })
    await waitFor(() => expect(document.activeElement).toBe(campo()))
    expect(campo().selectionStart).toBe(campo().value.length)
  })

  it('pedido de outro terminal não mexe neste campo', () => {
    abrir()
    pedir({ kind: 'quote', text: 'trecho' }, 'k1')
    expect(campo().value).toBe('')
    expect(useStore.getState().fieldRequests.k1).toBeDefined()
  })
})

describe('enviar sem tocar no campo', () => {
  it('Claude ocioso, mode enter: send_message com o texto da ação; o rascunho fica; balão otimista', () => {
    abrir()
    digitar('rascunho')
    pedir({ kind: 'send', text: '> a\n\nSim.', mode: 'enter' })
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: '> a\n\nSim.' }])
    expect(campo().value).toBe('rascunho')
    expect(balões()).toEqual(['> a\n\nSim.'])
    expect(enfileirar).not.toHaveBeenCalled()
  })

  it('Claude trabalhando, mode enter: entra no turno; o campo fica', () => {
    trabalhando('c1')
    abrir()
    digitar('rascunho')
    pedir({ kind: 'send', text: 'Sim', mode: 'enter' })
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: 'Sim' }])
    expect(enfileirar).not.toHaveBeenCalled()
    expect(campo().value).toBe('rascunho')
  })

  it('Claude trabalhando, mode queue: vai para a fila (alt-enter), não entra no turno; o campo fica', async () => {
    trabalhando('c1')
    abrir()
    digitar('rascunho')
    pedir({ kind: 'send', text: 'Explique melhor', mode: 'queue' })
    expect(enfileirar).toHaveBeenCalledWith(1, 'claude', 'Explique melhor', 'alt-enter')
    expect(enviadas).toEqual([])
    expect(campo().value).toBe('rascunho')
    await waitFor(() => expect(useStore.getState().queues['1:claude']?.items.map((i) => i.id)).toEqual([7]))
    expect(campo().value).toBe('rascunho')
  })

  it('Kimi trabalhando (sem mensagem no meio do turno), mode enter: vai para a fila (enter-busy)', () => {
    trabalhando('k1')
    abrir('k1')
    digitar('rascunho')
    pedir({ kind: 'send', text: 'Sim', mode: 'enter' }, 'k1')
    expect(enfileirar).toHaveBeenCalledWith(1, 'kimi', 'Sim', 'enter-busy')
    expect(enviadas).toEqual([])
    expect(campo().value).toBe('rascunho')
  })

  it('a fila recusa: o campo continua intacto e o motivo aparece', async () => {
    enfileirar.mockRejectedValue(new Error('a fila já tem 20 mensagens'))
    trabalhando('c1')
    abrir()
    digitar('rascunho')
    pedir({ kind: 'send', text: 'Explique melhor', mode: 'queue' })
    await waitFor(() => expect(screen.getByText(/a fila já tem 20 mensagens/)).toBeTruthy())
    expect(campo().value).toBe('rascunho')
  })

  it('um pedido consumido não roda de novo num re-render nem numa remontagem', () => {
    const { rerender, unmount } = abrir()
    pedir({ kind: 'send', text: 'Sim', mode: 'enter' })
    expect(enviadas).toHaveLength(1)
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
    rerender(<WsContext.Provider value={ws}><ChatInput key="c1" localId="c1" disabled /></WsContext.Provider>)
    rerender(<WsContext.Provider value={ws}><ChatInput key="c1" localId="c1" disabled={false} /></WsContext.Provider>)
    unmount()
    abrir()
    expect(enviadas).toHaveLength(1)
    // O mesmo texto de novo é outro pedido: sai outra vez.
    pedir({ kind: 'send', text: 'Sim', mode: 'enter' })
    expect(enviadas).toHaveLength(2)
  })
})

describe('enviar com o cache frio', () => {
  it('o aviso segura a ação; Enviar assim manda a ação, e o rascunho fica', () => {
    useStore.setState({ sessions: { c1: fria() } })
    abrir()
    digitar('rascunho')
    pedir({ kind: 'send', text: '> a\n\nSim.', mode: 'enter' })
    expect(enviadas).toEqual([])
    expect(faixa()).not.toBeNull()
    expect(campo().value).toBe('rascunho')
    fireEvent.click(screen.getByTestId('cold-send'))
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: '> a\n\nSim.' }])
    expect(campo().value).toBe('rascunho')
    expect(faixa()).toBeNull()
    expect(useStore.getState().sessions.c1.activeAt).toBeDefined()
  })

  it('ação de fila segurada: Enviar assim põe a ação na fila', () => {
    useStore.setState({ sessions: { c1: fria() } })
    abrir()
    digitar('rascunho')
    pedir({ kind: 'send', text: 'Explique', mode: 'queue' })
    fireEvent.click(screen.getByTestId('cold-send'))
    expect(enfileirar).toHaveBeenCalledWith(1, 'claude', 'Explique', 'alt-enter')
    expect(campo().value).toBe('rascunho')
  })

  it('Enviar assim com a ação segurada não depende do campo (vazio também envia)', () => {
    useStore.setState({ sessions: { c1: fria() } })
    abrir()
    pedir({ kind: 'send', text: 'Sim.', mode: 'enter' })
    fireEvent.click(screen.getByTestId('cold-send'))
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: 'Sim.' }])
  })

  it('Cancelar descarta a ação segurada; o rascunho fica; o Enter depois pergunta pelo rascunho', () => {
    useStore.setState({ sessions: { c1: fria() } })
    abrir()
    digitar('rascunho')
    pedir({ kind: 'send', text: 'Sim.', mode: 'enter' })
    fireEvent.click(screen.getByTestId('cold-cancel'))
    expect(faixa()).toBeNull()
    expect(enviadas).toEqual([])
    expect(campo().value).toBe('rascunho')
    fireEvent.keyDown(campo(), { key: 'Enter' })
    expect(faixa()).not.toBeNull()
    fireEvent.click(screen.getByTestId('cold-send'))
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: 'rascunho' }])
  })

  it('Compactar antes manda /compact; a ação vai para a fila quando a compactação começa; o rascunho fica', () => {
    useStore.setState({ sessions: { c1: fria() } })
    abrir()
    digitar('rascunho')
    pedir({ kind: 'send', text: 'Sim.', mode: 'enter' })
    fireEvent.click(screen.getByTestId('cold-compact'))
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: '/compact' }])
    expect(faixa()).toBeNull()
    // Antes de a compactação começar, a fila entregaria na hora (sessão livre).
    expect(enfileirar).not.toHaveBeenCalled()
    act(() => trabalhando('c1'))
    expect(enfileirar).toHaveBeenCalledTimes(1)
    expect(enfileirar).toHaveBeenCalledWith(1, 'claude', 'Sim.', 'enter-busy')
    expect(campo().value).toBe('rascunho')
  })

  describe('Compactar antes com a ação segurada: o que desarma', () => {
    afterEach(() => { vi.useRealTimers() })
    const compactarComAcao = () => {
      pedir({ kind: 'send', text: 'Sim.', mode: 'enter' })
      fireEvent.click(screen.getByTestId('cold-compact'))
      expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: '/compact' }])
    }

    it('a compactação não começa em 30 s: a ação é esquecida', () => {
      vi.useFakeTimers()
      useStore.setState({ sessions: { c1: fria() } })
      abrir()
      compactarComAcao()
      act(() => { vi.advanceTimersByTime(29_999) })
      act(() => { vi.advanceTimersByTime(1) })
      act(() => trabalhando('c1'))
      expect(enfileirar).not.toHaveBeenCalled()
    })

    it('antes dos 30 s ainda vale', () => {
      vi.useFakeTimers()
      useStore.setState({ sessions: { c1: fria() } })
      abrir()
      compactarComAcao()
      act(() => { vi.advanceTimersByTime(29_000) })
      act(() => trabalhando('c1'))
      expect(enfileirar).toHaveBeenCalledWith(1, 'claude', 'Sim.', 'enter-busy')
    })

    it('o operador manda outra coisa: o turno dela não leva a ação junto', () => {
      useStore.setState({ sessions: { c1: fria() } })
      abrir()
      compactarComAcao()
      digitar('outra coisa')
      fireEvent.keyDown(campo(), { key: 'Enter' })
      expect(enviadas).toEqual([
        { type: 'send_message', localId: 'c1', text: '/compact' },
        { type: 'send_message', localId: 'c1', text: 'outra coisa' },
      ])
      act(() => trabalhando('c1'))
      expect(enfileirar).not.toHaveBeenCalled()
    })

    it('outra ação do menu também desarma', () => {
      useStore.setState({ sessions: { c1: fria() } })
      abrir()
      compactarComAcao()
      pedir({ kind: 'send', text: 'Não.', mode: 'enter' })
      act(() => trabalhando('c1'))
      expect(enfileirar).not.toHaveBeenCalledWith(1, 'claude', 'Sim.', expect.anything())
    })

    it('trocar de terminal desarma', () => {
      useStore.setState({ sessions: { c1: fria(), k1: sess('k1', 'kimi') } })
      const { rerender } = render(<WsContext.Provider value={ws}><ChatInput localId="c1" disabled={false} /></WsContext.Provider>)
      compactarComAcao()
      rerender(<WsContext.Provider value={ws}><ChatInput localId="k1" disabled={false} /></WsContext.Provider>)
      act(() => trabalhando('k1'))
      act(() => trabalhando('c1'))
      expect(enfileirar).not.toHaveBeenCalled()
    })
  })
})
