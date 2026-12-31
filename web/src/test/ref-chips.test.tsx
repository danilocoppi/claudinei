import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor, act, within } from '@testing-library/react'

// Só a fila e as rotas do ramo são falsas.
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  addToQueue: vi.fn(),
}))
vi.mock('../branch/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../branch/api')>()),
  openSide: vi.fn(),
}))

import { ChatInput } from '../components/ChatInput'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import { useSideStore } from '../branch/sideStore'
import { DEFAULT_APPEARANCE } from '../appearance'
import { addToQueue } from '../api'
import { openSide, type SideInfo } from '../branch/api'
import { expandRefs, useRefChips, REF_CHIPS_KEY, type RefChip } from '../chat/refChips'
import type { EngineMeta, OperatorQueue, SessionInfo } from '../types'

/**
 * Etiquetas de "Conversar sobre": trechos guardados acima do campo, por
 * terminal, que viram citações no começo da próxima mensagem enviada pelo
 * campo (Enter, botão, fila).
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
const haMin = (min: number) => new Date(Date.now() - min * MIN).toISOString().slice(0, 19).replace('T', ' ')
const sess = (localId: string, engine: string, o: Partial<SessionInfo> = {}): SessionInfo => ({
  localId, projectId: 1, status: 'idle', engineSessionId: 'c', engine, updatedAt: haMin(1), ...o,
})
/** Parada há 90 min com contexto acima da primeira faixa: o aviso de cache frio pergunta. */
const fria = () => sess('c1', 'claude', { turnEndedAt: haMin(90), contextTokens: 250_000, contextWindow: 1_000_000 })
const fila = (engine: string, o: Partial<OperatorQueue> = {}): OperatorQueue =>
  ({ projectId: 1, engine, items: [], paused: false, pauseReason: null, ...o })
const side = (engine: string): SideInfo => ({
  id: 's1', projectId: 1, engine, status: 'starting', mode: 'seed', cutAt: null, files: 'can_write',
  question: null, openedAt: '2026-11-20T12:00:00Z',
})

let enviadas: unknown[]
const ws = { send: (m: unknown) => enviadas.push(m) } as never
const enfileirar = vi.mocked(addToQueue)

beforeEach(() => {
  enviadas = []
  localStorage.clear()
  useRefChips.setState({ chips: {} })
  enfileirar.mockReset()
  enfileirar.mockImplementation(async (_projectId, engine, text, via) =>
    fila(engine, { items: [{ id: 7, text, createdAt: '2026-12-11 12:00:00', via }] }))
  vi.mocked(openSide).mockReset()
  vi.mocked(openSide).mockImplementation(async (_p, engine) => side(engine))
  useSideStore.setState({ sides: {}, replaceAsk: null, appendRequest: null })
  useStore.setState({
    projects: [{ id: 1, name: 'Alpha', path: '/a', color: '#fff', icon: '📁' }],
    groups: [], sectors: [], schedules: [],
    sessions: { c1: sess('c1', 'claude'), k1: sess('k1', 'kimi') },
    chat: {}, unread: {}, streaming: {}, historyLoadedFor: {}, queues: {}, fieldRequests: {},
    view: 'chat', activeLocalId: 'c1', engines: [CLAUDE, KIMI], appearance: DEFAULT_APPEARANCE,
    authStatus: "ready", me: { setupRequired: false, id: 1, username: 'u', isAdmin: true },
  })
  useStore.getState().setContextAlert({ steps: [200_000, 400_000, 600_000] })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const abrir = (localId = 'c1') =>
  render(<WsContext.Provider value={ws}><ChatInput key={localId} localId={localId} disabled={false} /></WsContext.Provider>)
const campo = () => screen.getByRole('textbox') as HTMLTextAreaElement
const digitar = (texto: string) => fireEvent.change(campo(), { target: { value: texto } })
const enter = () => fireEvent.keyDown(campo(), { key: 'Enter' })
const etiquetar = (text: string, localId = 'c1') => act(() => useRefChips.getState().add(localId, text))
const etiquetas = (localId = 'c1') => (useRefChips.getState().chips[localId] ?? []).map((c) => c.text)
const chip = (id: string, text: string): RefChip => ({ id, text })

describe('expandRefs', () => {
  it('sem etiquetas: só o texto digitado', () => {
    expect(expandRefs([], 'oi')).toBe('oi')
  })

  it('uma etiqueta, com e sem texto', () => {
    expect(expandRefs([chip('1', 'a')], 'e isto?')).toBe('> a\n\ne isto?')
    expect(expandRefs([chip('1', 'a')], '')).toBe('> a')
  })

  it('duas etiquetas, na ordem de adição, com e sem texto; cada linha vira citação', () => {
    const duas = [chip('1', 'a'), chip('2', 'b\nc')]
    expect(expandRefs(duas, 'compare')).toBe('> a\n\n> b\n> c\n\ncompare')
    expect(expandRefs(duas, '')).toBe('> a\n\n> b\n> c')
  })
})

describe('store das etiquetas', () => {
  it('add grava no localStorage e um módulo novo lê de volta', async () => {
    useRefChips.getState().add('c1', 'primeiro')
    useRefChips.getState().add('c1', 'segundo')
    expect(JSON.parse(localStorage.getItem(REF_CHIPS_KEY) ?? '{}').c1).toHaveLength(2)
    vi.resetModules()
    const novo = await import('../chat/refChips')
    expect(novo.useRefChips.getState().chips.c1.map((c) => c.text)).toEqual(['primeiro', 'segundo'])
  })

  it('remove tira só a etiqueta pedida; clear tira as do terminal', () => {
    useRefChips.getState().add('c1', 'a')
    useRefChips.getState().add('c1', 'b')
    useRefChips.getState().add('k1', 'c')
    const [a] = useRefChips.getState().chips.c1
    useRefChips.getState().remove('c1', a.id)
    expect(etiquetas()).toEqual(['b'])
    useRefChips.getState().clear('c1')
    expect(useRefChips.getState().chips.c1).toBeUndefined()
    expect(etiquetas('k1')).toEqual(['c'])
  })

  it('lixo no localStorage não quebra a carga', async () => {
    localStorage.setItem(REF_CHIPS_KEY, '{"c1": "não é lista", "k1": [{"id": 1}]}')
    vi.resetModules()
    const novo = await import('../chat/refChips')
    expect(novo.useRefChips.getState().chips).toEqual({})
  })
})

describe('etiquetas no campo', () => {
  it('mostram as primeiras palavras, com o trecho inteiro no title', () => {
    const longo = 'Este é um trecho comprido que passa bastante dos quarenta caracteres'
    etiquetar(longo)
    abrir()
    const label = screen.getByTestId('ref-chip-label')
    expect(label.textContent!.endsWith('…')).toBe(true)
    expect(label.textContent!.length).toBeLessThanOrEqual(41)
    expect(screen.getByTestId('ref-chip').getAttribute('title')).toBe(longo)
  })

  it('o × remove a etiqueta', () => {
    etiquetar('a')
    etiquetar('b')
    abrir()
    fireEvent.click(screen.getAllByRole('button', { name: 'Remover referência' })[0])
    expect(etiquetas()).toEqual(['b'])
    expect(screen.getAllByTestId('ref-chip')).toHaveLength(1)
  })

  it('clique na etiqueta abre um balão com o trecho inteiro', () => {
    const longo = 'Este é um trecho comprido que passa bastante dos quarenta caracteres'
    etiquetar(longo)
    abrir()
    expect(screen.queryByTestId('ref-chip-full')).toBeNull()
    fireEvent.click(screen.getByTestId('ref-chip-label'))
    expect(screen.getByTestId('ref-chip-full').textContent).toBe(longo)
  })

  it('Enter com uma etiqueta e "e isto?" manda a citação e o texto, e limpa as etiquetas', () => {
    etiquetar('a')
    abrir()
    digitar('e isto?')
    enter()
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: '> a\n\ne isto?' }])
    expect(etiquetas()).toEqual([])
    expect(screen.queryByTestId('ref-chip')).toBeNull()
    expect(campo().value).toBe('')
  })

  it('Enter com etiqueta e campo vazio manda só a citação', () => {
    etiquetar('a')
    abrir()
    enter()
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: '> a' }])
    expect(etiquetas()).toEqual([])
  })

  it('o botão Enviar também expande e limpa', () => {
    etiquetar('a')
    abrir()
    digitar('oi')
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: '> a\n\noi' }])
    expect(etiquetas()).toEqual([])
  })

  it('a combinação da fila põe o texto expandido na fila e limpa as etiquetas', () => {
    etiquetar('a')
    abrir()
    digitar('oi')
    fireEvent.keyDown(campo(), { key: 'Enter', altKey: true })
    expect(enfileirar).toHaveBeenCalledWith(1, 'claude', '> a\n\noi', 'alt-enter')
    expect(etiquetas()).toEqual([])
  })

  it('a fila recusa: o texto e as etiquetas voltam', async () => {
    enfileirar.mockRejectedValue(new Error('a fila já tem 20 mensagens'))
    etiquetar('a')
    abrir()
    digitar('oi')
    fireEvent.keyDown(campo(), { key: 'Enter', altKey: true })
    expect(etiquetas()).toEqual([])
    await waitFor(() => expect(screen.getByText(/a fila já tem 20 mensagens/)).toBeTruthy())
    expect(campo().value).toBe('')
    fireEvent.click(screen.getByText('Pôr no campo'))
    expect(campo().value).toBe('oi')
    expect(etiquetas()).toEqual(['a'])
  })

  it('trocar de terminal e voltar mantém as etiquetas do primeiro', () => {
    etiquetar('a')
    const { unmount } = abrir('c1')
    expect(screen.getAllByTestId('ref-chip')).toHaveLength(1)
    unmount()
    const outro = abrir('k1')
    expect(screen.queryByTestId('ref-chip')).toBeNull()
    outro.unmount()
    abrir('c1')
    expect(within(screen.getByTestId('ref-chip')).getByTestId('ref-chip-label').textContent).toBe('a')
    expect(etiquetas()).toEqual(['a'])
  })

  it('comando ! ignora as etiquetas e as mantém', () => {
    etiquetar('a')
    abrir()
    digitar('!ls')
    enter()
    expect(enviadas).toEqual([{ type: 'shell', localId: 'c1', command: 'ls' }])
    expect(etiquetas()).toEqual(['a'])
  })

  it('/side ignora as etiquetas e as mantém', async () => {
    etiquetar('a')
    abrir()
    digitar('/side pergunta')
    enter()
    await waitFor(() => expect(openSide).toHaveBeenCalled())
    expect(enviadas).toEqual([])
    expect(etiquetas()).toEqual(['a'])
  })

  it('comando de barra vai sem as etiquetas e as mantém', () => {
    etiquetar('a')
    abrir()
    // Com o espaço o menu de barra fecha, e o Enter envia em vez de escolher.
    digitar('/compact ')
    enter()
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: '/compact' }])
    expect(etiquetas()).toEqual(['a'])
  })

  it('caminho no começo não é comando de barra: vai com as etiquetas e as limpa', () => {
    etiquetar('a')
    abrir()
    digitar('/home/x/a.ts por quê?')
    enter()
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: '> a\n\n/home/x/a.ts por quê?' }])
    expect(etiquetas()).toEqual([])
  })

  it('ação do menu (enviar sem tocar no campo) não usa nem limpa as etiquetas', () => {
    etiquetar('a')
    abrir()
    act(() => useStore.getState().requestField('c1', { kind: 'send', text: '> b\n\nSim.', mode: 'enter' }))
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: '> b\n\nSim.' }])
    expect(etiquetas()).toEqual(['a'])
  })

  it('cache frio segura o envio com as etiquetas; Enviar assim expande e limpa', () => {
    useStore.setState({ sessions: { c1: fria() } })
    etiquetar('a')
    abrir()
    enter()
    expect(enviadas).toEqual([])
    expect(screen.queryByTestId('cold-alert')).not.toBeNull()
    expect(etiquetas()).toEqual(['a'])
    fireEvent.click(screen.getByTestId('cold-send'))
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: '> a' }])
    expect(etiquetas()).toEqual([])
  })
})
