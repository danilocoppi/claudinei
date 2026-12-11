import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor, act } from '@testing-library/react'

vi.mock('../marks/api', () => ({
  fetchMarks: vi.fn(),
  createMark: vi.fn(),
  patchMark: vi.fn(),
  deleteMark: vi.fn(),
  clearDoneMarks: vi.fn(),
}))
vi.mock('../chat/findRun', () => ({ gotoMessage: vi.fn() }))
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  fetchProgress: vi.fn(),
  clearProgress: vi.fn(),
}))

import { ProgressColumn } from '../components/ProgressColumn'
import { useStore, progressKey } from '../store'
import { useColumnStore } from '../browser/columnStore'
import { clearDoneMarks, createMark, deleteMark, patchMark } from '../marks/api'
import { gotoMessage } from '../chat/findRun'
import { clearProgress, fetchProgress } from '../api'
import type { OperatorMark, Progress, SessionInfo } from '../types'

/**
 * O cartão "Esperando você" do Acompanhamento: os itens que o agente pôs em
 * `waiting` e as pendências do próprio operador (marcas de trecho), cada um com
 * caixinha. Feito de item do agente é guardado pelo texto exato; o "Descartar"
 * do Acompanhamento não apaga as pendências do operador.
 */
const ITEM = 'Empacotar a versão 2'

const andamento = (o: Partial<Progress> = {}): Progress => ({
  title: 'Versão 2', now: { title: 'Testando' }, tasks: [],
  waiting: [ITEM], updatedAt: new Date().toISOString(), ...o,
})

const sess = (o: Partial<SessionInfo> = {}): SessionInfo => ({
  localId: 'c1', projectId: 1, status: 'idle', engineSessionId: 'conv-1', engine: 'claude', updatedAt: 'x', ...o,
})

let seq = 0
const marca = (over: Partial<OperatorMark> = {}): OperatorMark => ({
  id: ++seq, projectId: 1, engine: 'claude', engineSessionId: 'conv-1', pos: 20,
  quote: 'revisar o README', prefix: '', suffix: '', origin: 'message', state: 'open',
  everOpen: true, createdAt: '2026-12-11T10:00:00.000Z', doneAt: null, ...over,
})
const feitoDoAgente = (quote = ITEM) =>
  marca({ origin: 'agent_waiting', quote, state: 'done', engineSessionId: null, pos: null })

/** A coluna com o acompanhamento `progress` (já lido) e as marcas `marks` do terminal. */
async function abre(progress: Progress | null, marks: OperatorMark[] = []) {
  vi.mocked(fetchProgress).mockResolvedValue({ progress, path: '' })
  useStore.getState().setMarks(1, 'claude', marks)
  render(<ProgressColumn projectId={1} engine="claude" localId="c1" sessionStatus="idle" />)
  await waitFor(() => expect(fetchProgress).toHaveBeenCalled())
  await act(async () => {})
}

beforeEach(() => {
  localStorage.clear()
  useStore.setState({ progress: {}, marks: {}, sessions: { c1: sess() }, activeLocalId: 'c1', fieldRequests: {} })
  for (const fn of [fetchProgress, clearProgress, createMark, patchMark, deleteMark, clearDoneMarks, gotoMessage]) vi.mocked(fn).mockReset()
  vi.mocked(createMark).mockResolvedValue(feitoDoAgente())
  vi.mocked(patchMark).mockResolvedValue(null)
  vi.mocked(deleteMark).mockResolvedValue(undefined)
  vi.mocked(clearDoneMarks).mockResolvedValue(0)
  vi.mocked(clearProgress).mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); useColumnStore.setState({ fullscreen: false }) })

describe('cartão Esperando você: itens do agente', () => {
  it('"Feito" marca o item pelo texto exato e não envia nada', async () => {
    await abre(andamento())
    fireEvent.click(screen.getByRole('checkbox', { name: ITEM }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Feito' }))
    await waitFor(() => expect(createMark).toHaveBeenCalledWith(1, {
      engine: 'claude', engineSessionId: null, pos: null, quote: ITEM, prefix: '', suffix: '',
      origin: 'agent_waiting', state: 'done',
    }))
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
  })

  it('"Feito e avisar" também manda "Feito: <item>" pelo Enter', async () => {
    await abre(andamento())
    fireEvent.click(screen.getByRole('checkbox', { name: ITEM }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Feito e avisar' }))
    await waitFor(() => expect(useStore.getState().fieldRequests.c1)
      .toMatchObject({ kind: 'send', text: `Feito: ${ITEM}`, mode: 'enter' }))
    expect(createMark).toHaveBeenCalledWith(1, expect.objectContaining({ origin: 'agent_waiting', state: 'done', quote: ITEM }))
  })

  it('"Feito e avisar" fica desligado, com o motivo, quando o terminal não recebe mensagens', async () => {
    useStore.setState({ sessions: { c1: sess({ status: 'stopped' }) } })
    await abre(andamento())
    fireEvent.click(screen.getByRole('checkbox', { name: ITEM }))
    const avisar = screen.getByRole('menuitem', { name: 'Feito e avisar' })
    expect(avisar.getAttribute('aria-disabled')).toBe('true')
    expect(avisar.getAttribute('title')).toBe('Este terminal não está recebendo mensagens')
    fireEvent.click(avisar)
    expect(createMark).not.toHaveBeenCalled()
  })

  it('"Feito e avisar" com o terminal parado enquanto a marca gravava: mostra o motivo e não envia', async () => {
    let grava!: (m: OperatorMark) => void
    vi.mocked(createMark).mockReturnValue(new Promise((r) => { grava = r }))
    await abre(andamento())
    fireEvent.click(screen.getByRole('checkbox', { name: ITEM }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Feito e avisar' }))
    useStore.setState({ sessions: { c1: sess({ status: 'stopped' }) } })
    await act(async () => { grava(feitoDoAgente()) })
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
    expect(screen.getByRole('alert').textContent).toBe(
      'Marcado como feito, mas o aviso não foi enviado: Este terminal não está recebendo mensagens')
  })

  it('a mesma caixinha com a pergunta aberta fecha a pergunta', async () => {
    await abre(andamento())
    const caixa = screen.getByRole('checkbox', { name: ITEM })
    fireEvent.click(caixa)
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.pointerDown(caixa)
    fireEvent.click(caixa)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('Esc fecha a pergunta e devolve o foco à caixinha', async () => {
    await abre(andamento())
    const caixa = screen.getByRole('checkbox', { name: ITEM })
    fireEvent.click(caixa)
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Feito' }))
    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Feito e avisar' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(caixa)
  })

  it('outro item pelo teclado com a pergunta aberta: a pergunta nova é dele (Esc volta a ele)', async () => {
    const OUTRO = 'Publicar as notas'
    await abre(andamento({ waiting: [ITEM, OUTRO] }))
    fireEvent.click(screen.getByRole('checkbox', { name: ITEM }))
    // Sem ponteiro: o teclado aciona a outra caixinha com a pergunta da primeira aberta.
    const outra = screen.getByRole('checkbox', { name: OUTRO })
    fireEvent.click(outra)
    expect(screen.getAllByRole('menu')).toHaveLength(1)
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Feito' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(outra)
  })

  it('clique repetido antes de a marca chegar ao store não cria outra', async () => {
    await abre(andamento())
    const caixa = screen.getByRole('checkbox', { name: ITEM }) as HTMLInputElement
    fireEvent.click(caixa)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Feito' }))
    await waitFor(() => expect(createMark).toHaveBeenCalledTimes(1))
    await act(async () => {})
    // O servidor respondeu, mas a lista nova (WebSocket) ainda não chegou: a caixinha espera.
    expect(caixa.disabled).toBe(true)
    fireEvent.click(caixa)
    expect(screen.queryByRole('menu')).toBeNull()
    act(() => useStore.getState().setMarks(1, 'claude', [feitoDoAgente()]))
    expect(screen.queryByRole('checkbox', { name: ITEM })).toBeNull()
    expect(screen.getByRole('button', { name: 'Feitos (1)' })).toBeTruthy()
    expect(createMark).toHaveBeenCalledTimes(1)
  })

  it('o agente manda de novo o mesmo item: continua marcado', async () => {
    await abre(andamento(), [feitoDoAgente()])
    act(() => useStore.getState().setProgress(1, 'claude', andamento({ now: { title: 'outra etapa' }, updatedAt: new Date(Date.now() + 1000).toISOString() })))
    fireEvent.click(screen.getByRole('button', { name: 'Feitos (1)' }))
    const caixa = screen.getByRole('checkbox', { name: ITEM }) as HTMLInputElement
    expect(caixa.checked).toBe(true)
  })

  it('o agente tira o item: a marca some do cartão', async () => {
    await abre(andamento({ waiting: ['Outra coisa'] }), [feitoDoAgente()])
    expect(screen.getByText('Outra coisa')).toBeTruthy()
    expect(screen.queryByText(ITEM)).toBeNull()
    expect(screen.queryByRole('button', { name: /Feitos/ })).toBeNull()
  })

  it('desmarcar um item do agente apaga a marca', async () => {
    const m = feitoDoAgente()
    await abre(andamento(), [m])
    fireEvent.click(screen.getByRole('button', { name: 'Feitos (1)' }))
    fireEvent.click(screen.getByRole('checkbox', { name: ITEM }))
    await waitFor(() => expect(deleteMark).toHaveBeenCalledWith(1, m.id))
  })
})

describe('cartão Esperando você: itens do operador', () => {
  it('sem acompanhamento e com uma marca, o cartão aparece e o vazio não', async () => {
    await abre(null, [marca()])
    expect(screen.getByText('Esperando você')).toBeTruthy()
    expect(screen.getByText('revisar o README')).toBeTruthy()
    expect(screen.getByText('seu')).toBeTruthy()
    expect(screen.queryByText(/ainda não tem tarefa longa/)).toBeNull()
  })

  it('"Descartar" apaga só o Acompanhamento; as pendências do operador ficam', async () => {
    await abre(andamento(), [marca()])
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Descartar acompanhamento' }))
    await waitFor(() => expect(useStore.getState().progress[progressKey(1, 'claude')]).toBeNull())
    expect(clearProgress).toHaveBeenCalledWith(1, 'claude')
    expect(deleteMark).not.toHaveBeenCalled()
    expect(screen.getByText('Esperando você')).toBeTruthy()
    expect(screen.getByText('revisar o README')).toBeTruthy()
    expect(screen.queryByText(ITEM)).toBeNull()
  })

  it('a caixinha alterna o estado sem perguntar', async () => {
    const m = marca()
    await abre(null, [m])
    fireEvent.click(screen.getByRole('checkbox', { name: 'revisar o README' }))
    expect(screen.queryByRole('menu')).toBeNull()
    await waitFor(() => expect(patchMark).toHaveBeenCalledWith(1, m.id, { state: 'done' }))
  })

  it('texto ancorado na conversa atual leva à mensagem; sem âncora fica sem link', async () => {
    await abre(null, [
      marca({ quote: 'ancorada', pos: 42 }),
      marca({ quote: 'sem posição', pos: null }),
      marca({ quote: 'de outra conversa', engineSessionId: 'conv-velha' }),
    ])
    fireEvent.click(screen.getByRole('button', { name: 'ancorada' }))
    expect(gotoMessage).toHaveBeenCalledWith('c1', 42)
    expect(screen.queryByRole('button', { name: 'sem posição' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'de outra conversa' })).toBeNull()
    expect(screen.getByText('sem posição')).toBeTruthy()
    expect(screen.getByText('de outra conversa')).toBeTruthy()
  })
})

describe('cartão Esperando você: ir à mensagem com a coluna na frente do chat', () => {
  /** Como a coluna estava quando a ida à mensagem começou. */
  const naIda = () => {
    const visto: { open?: boolean; fullscreen?: boolean } = {}
    vi.mocked(gotoMessage).mockImplementation(() => {
      visto.open = useStore.getState().progressOpen
      visto.fullscreen = useColumnStore.getState().fullscreen
    })
    return visto
  }

  it('tela estreita: fecha a coluna e depois vai à mensagem', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(max-width: 768px)', media: q }))
    useStore.setState({ progressOpen: true })
    const visto = naIda()
    await abre(null, [marca({ quote: 'ancorada' })])
    fireEvent.click(screen.getByRole('button', { name: 'ancorada' }))
    expect(gotoMessage).toHaveBeenCalledWith('c1', 20)
    expect(visto.open).toBe(false)
  })

  it('coluna em tela cheia: sai da tela cheia (a coluna fica) e depois vai à mensagem', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q }))
    useStore.setState({ progressOpen: true })
    useColumnStore.setState({ fullscreen: true })
    const visto = naIda()
    await abre(null, [marca({ quote: 'ancorada' })])
    fireEvent.click(screen.getByRole('button', { name: 'ancorada' }))
    expect(gotoMessage).toHaveBeenCalledWith('c1', 20)
    expect(visto).toEqual({ open: true, fullscreen: false })
  })
})

describe('cartão Esperando você: feitos', () => {
  it('abertos primeiro (agente, depois operador); "Feitos (2)" recolhido, expande e limpa', async () => {
    await abre(andamento({ waiting: [ITEM, 'Escolher o nome'] }), [
      marca({ quote: 'aberta minha' }),
      marca({ quote: 'feita minha', state: 'done' }),
      feitoDoAgente(),
    ])
    const abertos = screen.getAllByRole('checkbox').map((c) => c.getAttribute('aria-label'))
    expect(abertos).toEqual(['Escolher o nome', 'aberta minha'])
    const feitos = screen.getByRole('button', { name: 'Feitos (2)' })
    expect(feitos.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('feita minha')).toBeNull()
    expect(screen.queryByText(ITEM)).toBeNull()
    fireEvent.click(feitos)
    expect(feitos.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('feita minha')).toBeTruthy()
    expect(screen.getByText(ITEM)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Limpar feitos' }))
    // Só as do operador: o feito de um item que o agente ainda lista fica.
    await waitFor(() => expect(clearDoneMarks).toHaveBeenCalledWith(1, 'claude', 'message'))
  })
})
