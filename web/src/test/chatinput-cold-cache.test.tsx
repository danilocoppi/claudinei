import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor, act } from '@testing-library/react'

// Só a fila é falsa: o upload segue pelo fetch (espionado no teste do anexo).
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  addToQueue: vi.fn(),
}))

import { ChatInput } from '../components/ChatInput'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import { DEFAULT_APPEARANCE } from '../appearance'
import { addToQueue } from '../api'
import type { EngineMeta, SessionInfo } from '../types'

/**
 * Aviso de cache frio: sessão Claude parada há mais de 60 min com o contexto na
 * primeira faixa do aviso de contexto. O Enviar não manda; a faixa acima do
 * campo oferece Enviar assim, Compactar antes ou Cancelar.
 */

const CLAUDE: EngineMeta = {
  id: 'claude', label: 'Claude Code', icon: 'claude', models: [''], efforts: ['auto'],
  permissions: ['default'], slashSource: 'protocol', slashCommands: [], midTurnInput: true,
  contextManagement: true,
}
const CODEX: EngineMeta = { ...CLAUDE, id: 'codex', label: 'Codex', icon: '◆' }

const MIN = 60_000
/** Carimbo como o SQLite grava (UTC, sem fuso), `min` minutos atrás. */
const haMin = (min: number) => new Date(Date.now() - min * MIN).toISOString().slice(0, 19).replace('T', ' ')
const sess = (o: Partial<SessionInfo> = {}): SessionInfo => ({
  localId: 'c1', projectId: 1, status: 'idle', engineSessionId: 'c', engine: 'claude',
  updatedAt: haMin(1), turnEndedAt: haMin(90), contextTokens: 250_000, contextWindow: 1_000_000, ...o,
})

let enviadas: unknown[]
const ws = { send: (m: unknown) => enviadas.push(m) } as never
const enfileirar = vi.mocked(addToQueue)

const comSessao = (o: Partial<SessionInfo> = {}) => useStore.setState({ sessions: { c1: sess(o) } })

beforeEach(() => {
  enviadas = []
  localStorage.clear()
  enfileirar.mockReset()
  enfileirar.mockResolvedValue({ projectId: 1, engine: 'claude', items: [], paused: false, pauseReason: null })
  useStore.setState({
    projects: [{ id: 1, name: 'Alpha', path: '/a', color: '#fff', icon: '📁' }],
    groups: [], sectors: [], schedules: [],
    sessions: { c1: sess() },
    chat: {}, unread: {}, streaming: {}, historyLoadedFor: {}, queues: {},
    view: 'chat', activeLocalId: 'c1', engines: [CLAUDE, CODEX], appearance: DEFAULT_APPEARANCE,
    me: { setupRequired: false, id: 1, username: 'u', isAdmin: true },
  })
  useStore.getState().setContextAlert({ steps: [200_000, 400_000, 600_000] })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const abrir = () =>
  render(<WsContext.Provider value={ws}><ChatInput key="c1" localId="c1" disabled={false} /></WsContext.Provider>)
const campo = () => screen.getByRole('textbox') as HTMLTextAreaElement
const digitar = (texto: string) => fireEvent.change(campo(), { target: { value: texto } })
const enter = () => fireEvent.keyDown(campo(), { key: 'Enter' })
const faixa = () => screen.queryByTestId('cold-alert')

describe('aviso de cache frio no Enviar', () => {
  it('parada há mais de 1 h com contexto grande: não envia e mostra a faixa', () => {
    abrir()
    digitar('voltei, continue')
    enter()
    expect(enviadas).toEqual([])
    expect(campo().value).toBe('voltei, continue')
    expect(faixa()?.textContent).toContain('1 h 30 min')
    expect(faixa()?.textContent).toContain('~250k tokens')
  })

  it('o botão Enviar também é interceptado', () => {
    abrir()
    digitar('voltei')
    fireEvent.click(screen.getByText('Enviar'))
    expect(enviadas).toEqual([])
    expect(faixa()).not.toBeNull()
  })

  it('Enviar assim manda como digitado e não pergunta de novo', () => {
    abrir()
    digitar('voltei, continue')
    enter()
    fireEvent.click(screen.getByTestId('cold-send'))
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: 'voltei, continue' }])
    expect(campo().value).toBe('')
    expect(faixa()).toBeNull()
    digitar('mais uma')
    enter()
    expect(enviadas).toHaveLength(2)
    expect(faixa()).toBeNull()
  })

  it('Compactar antes manda /compact e mantém o texto no campo; depois envia sem perguntar', () => {
    abrir()
    digitar('voltei, continue')
    enter()
    fireEvent.click(screen.getByTestId('cold-compact'))
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: '/compact' }])
    expect(campo().value).toBe('voltei, continue')
    expect(faixa()).toBeNull()
    enter()
    expect(enviadas).toEqual([
      { type: 'send_message', localId: 'c1', text: '/compact' },
      { type: 'send_message', localId: 'c1', text: 'voltei, continue' },
    ])
  })

  it('Cancelar fecha a faixa, mantém o texto e o próximo Enviar pergunta de novo', () => {
    abrir()
    digitar('voltei')
    enter()
    fireEvent.click(screen.getByTestId('cold-cancel'))
    expect(faixa()).toBeNull()
    expect(campo().value).toBe('voltei')
    expect(enviadas).toEqual([])
    enter()
    expect(faixa()).not.toBeNull()
    expect(enviadas).toEqual([])
  })

  it('volta a perguntar se ficar parada mais de 1 h outra vez', () => {
    abrir()
    digitar('a')
    enter()
    fireEvent.click(screen.getByTestId('cold-send'))
    // O "agora" do Enviar assim virou passado: mais 2 h parada (o banco também).
    act(() => useStore.setState((s) => ({ sessions: { c1: { ...s.sessions.c1, turnEndedAt: haMin(121), activeAt: Date.now() - 120 * MIN } } })))
    digitar('b')
    enter()
    expect(enviadas).toHaveLength(1)
    expect(faixa()?.textContent).toContain('2 h')
  })

  it('anexos vão junto no Enviar assim', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ path: '/ups/001-a.png', name: '001-a.png' }), { status: 201, headers: { 'Content-Type': 'application/json' } }))
    abrir()
    fireEvent.paste(campo(), { clipboardData: { files: [new File(['x'], 'a.png', { type: 'image/png' })] } })
    await waitFor(() => expect(campo().value).toContain('[📎 001-a.png]'))
    digitar(`olhe ${campo().value}`)
    enter()
    expect(enviadas).toEqual([])
    fireEvent.click(screen.getByTestId('cold-send'))
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: 'olhe /ups/001-a.png' }])
  })

  it('Compactar antes mantém os anexos valendo para o envio seguinte', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ path: '/ups/002-b.png', name: '002-b.png' }), { status: 201, headers: { 'Content-Type': 'application/json' } }))
    abrir()
    fireEvent.paste(campo(), { clipboardData: { files: [new File(['x'], 'b.png', { type: 'image/png' })] } })
    await waitFor(() => expect(campo().value).toContain('[📎 002-b.png]'))
    // Só o anexo: o texto enviado começa com "/" (o caminho), mas não é comando de barra.
    enter()
    expect(enviadas).toEqual([])
    fireEvent.click(screen.getByTestId('cold-compact'))
    expect(campo().value).toContain('[📎 002-b.png]')
    enter()
    expect(enviadas.at(-1)).toEqual({ type: 'send_message', localId: 'c1', text: '/ups/002-b.png' })
  })

  it('a combinação da fila também pergunta; Enviar assim põe na fila', () => {
    abrir()
    digitar('depois disso')
    fireEvent.keyDown(campo(), { key: 'Enter', altKey: true })
    expect(enfileirar).not.toHaveBeenCalled()
    expect(faixa()).not.toBeNull()
    fireEvent.click(screen.getByTestId('cold-send'))
    expect(enfileirar).toHaveBeenCalledWith(1, 'claude', 'depois disso', 'alt-enter')
    expect(enviadas).toEqual([])
  })

  it('parada há mais de um dia fala em dias', () => {
    comSessao({ turnEndedAt: haMin(26 * 60) })
    abrir()
    digitar('oi')
    enter()
    expect(faixa()?.textContent).toContain('1 dia')
  })

  it('comandos de barra nunca são interceptados', () => {
    abrir()
    // Com o espaço, o menu de comandos fica fechado e o Enter envia.
    digitar('/clear ')
    enter()
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: '/clear' }])
    expect(faixa()).toBeNull()
  })

  it('mensagem que começa com um caminho não é comando: pergunta como qualquer mensagem', () => {
    abrir()
    digitar('/home/x/a.ts por quê?')
    enter()
    expect(enviadas).toEqual([])
    expect(faixa()).not.toBeNull()
  })

  it('não pergunta: parada há menos de 1 h, contexto abaixo da primeira faixa, Codex, sem faixas, faixas ainda não lidas', () => {
    const casos: Array<() => void> = [
      () => comSessao({ turnEndedAt: haMin(30) }),
      () => comSessao({ contextTokens: 150_000 }),
      () => comSessao({ contextTokens: undefined }),
      () => comSessao({ engine: 'codex' }),
      () => useStore.getState().setContextAlert({ steps: [] }),
      () => useStore.setState({ contextAlertLoaded: false }),
    ]
    for (const [i, prepara] of casos.entries()) {
      useStore.getState().setContextAlert({ steps: [200_000, 400_000, 600_000] })
      comSessao()
      prepara()
      enviadas = []
      abrir()
      digitar(`caso ${i}`)
      enter()
      expect(enviadas, `caso ${i}`).toEqual([{ type: 'send_message', localId: 'c1', text: `caso ${i}` }])
      expect(faixa(), `caso ${i}`).toBeNull()
      cleanup()
    }
  })

  it('abrir a conversa (needs_attention → idle) não zera o relógio: ainda pergunta', () => {
    comSessao({ status: 'needs_attention' })
    abrir()
    act(() => useStore.getState().applyWsMessage({
      type: 'session_status', localId: 'c1', projectId: 1, engine: 'claude', status: 'idle', engineSessionId: 'c',
      contextTokens: 250_000, turnEndedAt: haMin(90), lastContextTokens: 250_000,
    }))
    digitar('voltei')
    enter()
    expect(enviadas).toEqual([])
    expect(faixa()).not.toBeNull()
  })

  it('sessão revivida depois do reinício (sem medição viva) pergunta no primeiro envio', () => {
    comSessao({ contextTokens: undefined, lastContextTokens: 300_000, turnEndedAt: haMin(180), updatedAt: haMin(0) })
    abrir()
    digitar('voltei')
    enter()
    expect(enviadas).toEqual([])
    expect(faixa()?.textContent).toContain('~300k tokens')
    expect(faixa()?.textContent).toContain('3 h')
  })

  it('Enviar assim com o campo vazio não envia nem conta como resposta', () => {
    abrir()
    digitar('oi')
    enter()
    digitar('   ')
    fireEvent.click(screen.getByTestId('cold-send'))
    expect(enviadas).toEqual([])
    expect(faixa()).toBeNull()
    expect(useStore.getState().sessions.c1.activeAt).toBeUndefined()
  })

  it('a faixa some se a sessão sair do estado parado (outro turno começou)', () => {
    abrir()
    digitar('oi')
    enter()
    expect(faixa()).not.toBeNull()
    act(() => useStore.getState().applyWsMessage({ type: 'session_status', localId: 'c1', projectId: 1, engine: 'claude', status: 'working', engineSessionId: 'c', contextTokens: 250_000 }))
    expect(faixa()).toBeNull()
  })
})
