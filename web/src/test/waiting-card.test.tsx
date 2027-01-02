import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, waitFor, act } from '@testing-library/react'

vi.mock('../branch/api', async (orig) => ({
  ...(await orig<typeof import('../branch/api')>()),
  openSide: vi.fn(), sendSide: vi.fn(),
}))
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
  delegateWaiting: vi.fn(),
}))

import { openSide, sendSide, type SideInfo } from '../branch/api'
import { useSideStore } from '../branch/sideStore'
import { ProgressColumn } from '../components/ProgressColumn'
import { useStore, progressKey } from '../store'
import { useColumnStore } from '../browser/columnStore'
import { clearDoneMarks, createMark, deleteMark, patchMark } from '../marks/api'
import { gotoMessage } from '../chat/findRun'
import { clearProgress, delegateWaiting, fetchProgress } from '../api'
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
  vi.mocked(delegateWaiting).mockReset()
  useStore.setState({ projects: [], engines: [], tasks: [] })
  useSideStore.setState({ sides: {} })
  useColumnStore.setState({ view: 'progress', previous: null, fullscreen: false, phone: false, front: null })
  useStore.setState({ progressOpen: true, progress: {}, marks: {}, sessions: { c1: sess() }, activeLocalId: 'c1', fieldRequests: {} })
  for (const fn of [openSide, sendSide, fetchProgress, clearProgress, createMark, patchMark, deleteMark, clearDoneMarks, gotoMessage]) vi.mocked(fn).mockReset()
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
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Explicar na lateral (/btw)' }))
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

/** Os pedidos de envio ao campo do chat `c1`, na ordem em que saíram. */
function envios() {
  const vistos: { id: number; text?: string; mode?: string }[] = []
  const fim = useStore.subscribe((s) => {
    const r = s.fieldRequests.c1
    if (r && !vistos.some((v) => v.id === r.id)) vistos.push(r as { id: number; text?: string; mode?: string })
  })
  return { vistos, fim }
}

describe('explicar uma pendência do agente', () => {
  const main = () => screen.getByRole('menuitem', { name: 'Explicar no chat principal' })
  const side = () => screen.getByRole('menuitem', { name: 'Explicar na lateral (/btw)' })
  const box = () => screen.getByRole('checkbox', { name: ITEM }) as HTMLInputElement
  const info: SideInfo = {
    id: 's1', projectId: 1, engine: 'claude', status: 'idle', mode: 'native', cutAt: null,
    files: 'no_edit_tools', question: null, openedAt: '2026-12-28T17:36:00Z',
  }
  const withSide = (status: SideInfo['status']) =>
    useSideStore.setState({ sides: { [progressKey(1, 'claude')]: { info: { ...info, status }, items: [] } } })

  it('no chat principal, cita só a pendência escolhida e usa a fila, mesmo durante o turno', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    useColumnStore.setState({ phone: true })
    useStore.setState({ sessions: { c1: sess({ status: 'working' }) } })
    const chosen = 'Autorizar a publicação?\nInclui o site'
    await abre(andamento({ waiting: [ITEM, chosen] }))
    const checkbox = screen.getByRole('checkbox', { name: chosen }) as HTMLInputElement
    fireEvent.click(checkbox)
    fireEvent.click(main())
    const req = useStore.getState().fieldRequests.c1
    expect(req).toMatchObject({ kind: 'send', mode: 'queue', text: expect.stringContaining('> Autorizar a publicação?\n> Inclui o site\n\nExplique') })
    expect(req?.text).not.toContain(ITEM)
    expect(req?.text).toContain('Não execute')
    expect(createMark).not.toHaveBeenCalled()
    expect(openSide).not.toHaveBeenCalled()
    expect(sendSide).not.toHaveBeenCalled()
    expect(checkbox.checked).toBe(false)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(useStore.getState().progressOpen).toBe(false)
  })

  it('abre a lateral com o item citado, sem tocar na principal ou marcar como feito', async () => {
    useStore.setState({ sessions: { c1: sess({ status: 'working' }) } })
    vi.mocked(openSide).mockResolvedValue(info)
    await abre(andamento())
    fireEvent.click(box())
    fireEvent.keyDown(side(), { key: 'Enter' })
    await waitFor(() => expect(useColumnStore.getState().view).toBe('side'))
    expect(vi.mocked(openSide).mock.calls).toEqual([[1, 'claude', expect.stringContaining(`> ${ITEM}\n\nExplique`)]])
    expect(sendSide).not.toHaveBeenCalled()
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
    expect(createMark).not.toHaveBeenCalled()
    expect(box().checked).toBe(false)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('reutiliza a lateral, evita duplicação e nunca envia para o chat principal em caso de erro', async () => {
    withSide('idle')
    let reject!: (e: Error) => void
    vi.mocked(sendSide).mockReturnValue(new Promise((_, fail) => { reject = fail }))
    await abre(andamento())
    fireEvent.click(box())
    fireEvent.click(side())
    expect(box().disabled).toBe(true)
    fireEvent.click(box())
    expect(screen.queryByRole('menu')).toBeNull()
    await act(async () => reject(new Error('sem conexão')))
    expect(screen.getByRole('alert').textContent).toContain('sem conexão')
    expect(box().disabled).toBe(false)
    expect(box().checked).toBe(false)
    expect(sendSide).toHaveBeenCalledTimes(1)
    expect(openSide).not.toHaveBeenCalled()
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
    expect(createMark).not.toHaveBeenCalled()
    vi.mocked(sendSide).mockResolvedValue(undefined)
    fireEvent.click(box())
    fireEvent.click(side())
    await waitFor(() => expect(useColumnStore.getState().view).toBe('side'))
    expect(sendSide).toHaveBeenLastCalledWith(1, 'claude', expect.stringContaining(ITEM))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('bloqueia somente a lateral quando ocupada e ambos os envios com a sessão parada', async () => {
    await abre(andamento())
    fireEvent.click(box())
    act(() => { withSide('working') })
    expect(side().getAttribute('title')).toBe('A conversa lateral está respondendo')
    expect(main().hasAttribute('aria-disabled')).toBe(false)
    fireEvent.click(side())
    act(() => useStore.setState({ sessions: { c1: sess({ status: 'stopped' }) } }))
    for (const entry of [main(), side()]) {
      expect(entry.getAttribute('aria-disabled')).toBe('true')
      fireEvent.click(entry)
    }
    expect(openSide).not.toHaveBeenCalled()
    expect(sendSide).not.toHaveBeenCalled()
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
    expect(createMark).not.toHaveBeenCalled()
  })

  it('fecha o menu quando uma atualização remove a pendência selecionada', async () => {
    await abre(andamento())
    fireEvent.click(box())
    act(() => useStore.getState().setProgress(1, 'claude', andamento({ waiting: ['Outra'], updatedAt: new Date(Date.now() + 1000).toISOString() })))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(createMark).not.toHaveBeenCalled()
  })
})

describe('decidir sobre uma pendência', () => {
  const choose = (name: string, item = ITEM) => {
    fireEvent.click(screen.getByRole('checkbox', { name: item }))
    fireEvent.click(screen.getByRole('menuitem', { name }))
  }

  it('Negar grava a decisão antes de citar apenas o item recusado e avisar o agente', async () => {
    const item = 'Publicar?\nInclui as notas.'
    let grava!: (m: OperatorMark) => void
    vi.mocked(createMark).mockReturnValue(new Promise(r => { grava = r }))
    await abre(andamento({ waiting: [ITEM, item] }))
    choose('Negar', item)
    expect(createMark).toHaveBeenCalledWith(1, expect.objectContaining({
      origin: 'agent_waiting', state: 'done', quote: item, decision: 'denied' as const, engine: 'claude',
    }))
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
    await act(async () => grava({ ...feitoDoAgente(item), decision: 'denied' as const }))
    const req = useStore.getState().fieldRequests.c1
    expect(req).toMatchObject({ kind: 'send', mode: 'enter', text: expect.stringContaining('> Publicar?\n> Inclui as notas.\n\nNegado. Não execute') })
    expect(req?.text).not.toContain(ITEM)
    expect(openSide).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('Negados fica separado de Feitos e de Aprovar todos', async () => {
    const mark = { ...feitoDoAgente(), decision: 'denied' as const }
    await abre(andamento({ waiting: [ITEM, 'Testar', 'Empacotar'] }), [mark])
    expect(screen.queryByRole('button', { name: /Feitos/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Negados (1)' }))
    expect(screen.getByText(ITEM)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar todos' }))
    await waitFor(() => expect(useStore.getState().fieldRequests.c1?.text).toBe('Aprovado, pode executar:\n- Testar\n- Empacotar'))
  })

  it('pode reabrir a única recusa sem enviar uma nova decisão', async () => {
    const mark = { ...feitoDoAgente(), decision: 'denied' as const }
    await abre(andamento(), [mark])
    fireEvent.click(screen.getByRole('button', { name: 'Negados (1)' }))
    expect(screen.queryByRole('checkbox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reabrir' }))
    await waitFor(() => expect(deleteMark).toHaveBeenCalledWith(1, mark.id))
    act(() => useStore.getState().setMarks(1, 'claude', []))
    expect(screen.getByRole('checkbox', { name: ITEM })).toBeTruthy()
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
  })

  it('não envia recusa se a gravação falhar ou outra tela já tiver respondido', async () => {
    vi.mocked(createMark).mockRejectedValue(new Error('já resolvida'))
    await abre(andamento())
    choose('Negar')
    expect((await screen.findByRole('alert')).textContent).toContain('já resolvida')
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
  })

  it('avisa se a sessão desaparecer ao registrar a recusa', async () => {
    let grava!: (m: OperatorMark) => void
    vi.mocked(createMark).mockReturnValue(new Promise(r => { grava = r }))
    await abre(andamento())
    choose('Negar')
    await act(async () => {
      useStore.setState({ sessions: {} })
      grava({ ...feitoDoAgente(), decision: 'denied' as const })
    })
    expect(screen.getByRole('alert').textContent).toContain('o agente não foi avisado')
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
  })

  it('Responder abre o campo com a citação sem enviar ou concluir', async () => {
    useColumnStore.setState({ fullscreen: true })
    await abre(andamento())
    choose('Responder…')
    expect(useStore.getState().fieldRequests.c1).toMatchObject({ kind: 'quote', text: ITEM })
    expect(useColumnStore.getState().fullscreen).toBe(false)
    expect(createMark).not.toHaveBeenCalled()
  })

  it('Pedir alternativa consulta na fila principal sem decidir', async () => {
    await abre(andamento())
    choose('Pedir alternativa')
    const req = useStore.getState().fieldRequests.c1
    expect(req).toMatchObject({ kind: 'send', mode: 'queue', text: expect.stringContaining(`> ${ITEM}\n\nProponha uma alternativa`) })
    expect(req?.text).toContain('sem executar')
    expect(createMark).not.toHaveBeenCalled()
  })

  it('aprova só com condições preenchidas, sem trocar o rascunho por uma aprovação irrestrita', async () => {
    await abre(andamento())
    choose('Aprovar com condições…')
    const input = screen.getByRole('textbox')
    const submit = screen.getByRole('button', { name: 'Enviar aprovação' }) as HTMLButtonElement
    fireEvent.change(input, { target: { value: '  ' } })
    expect(submit.disabled).toBe(true)
    expect(createMark).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: 'Só em staging.\nSem publicar.' } })
    fireEvent.click(submit)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(createMark).toHaveBeenCalledWith(1, expect.objectContaining({ decision: 'conditional', quote: ITEM }))
    const req = useStore.getState().fieldRequests.c1
    expect(req).toMatchObject({ mode: 'enter', text: expect.stringContaining('Aprovo somente se') })
    expect(req?.text).toContain('Só em staging.\nSem publicar.')
    expect(req?.text).not.toContain('Pode executar.')
  })

  it('Esc e retirada do item descartam o formulário sem enviar', async () => {
    await abre(andamento())
    choose('Aprovar com condições…')
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    choose('Delegar…')
    act(() => useStore.getState().setProgress(1, 'claude', andamento({ waiting: ['Outra'] })))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(createMark).not.toHaveBeenCalled()
    expect(delegateWaiting).not.toHaveBeenCalled()
  })

  it('verifica em modo de leitura na fila, sem dar baixa', async () => {
    await abre(andamento())
    choose('Verificar automaticamente')
    expect(useStore.getState().fieldRequests.c1).toMatchObject({ mode: 'queue', text: expect.stringContaining('somente leitura') })
    expect(createMark).not.toHaveBeenCalled()
  })

  it('continuar sem isso registra a decisão e pede apenas o trabalho independente', async () => {
    await abre(andamento())
    choose('Continuar sem isso')
    await waitFor(() => expect(useStore.getState().fieldRequests.c1).toMatchObject({ mode: 'enter', text: expect.stringContaining('Não o execute') }))
    expect(createMark).toHaveBeenCalledWith(1, expect.objectContaining({ quote: ITEM, decision: 'skipped' }))
  })

  it('avalia impacto exclusivamente na lateral e respeita a lateral ocupada', async () => {
    vi.mocked(openSide).mockRejectedValue(Object.assign(new Error('ocupada'), { code: 'side_busy' }))
    await abre(andamento())
    choose('Avaliar impacto (/btw)')
    await screen.findByRole('alert')
    expect(openSide).toHaveBeenCalledWith(1, 'claude', expect.stringContaining(`> ${ITEM}\n\nAvalie o impacto`))
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
    expect(createMark).not.toHaveBeenCalled()
  })

  it('terminal parado desativa as novas ações', async () => {
    useStore.setState({ sessions: { c1: sess({ status: 'stopped' }) } })
    await abre(andamento())
    fireEvent.click(screen.getByRole('checkbox', { name: ITEM }))
    for (const name of ['Negar', 'Responder…', 'Pedir alternativa', 'Aprovar com condições…', 'Verificar automaticamente',
      'Continuar sem isso', 'Avaliar impacto (/btw)', 'Delegar…']) {
      const button = screen.getByRole('menuitem', { name })
      expect(button.getAttribute('aria-disabled')).toBe('true')
      fireEvent.click(button)
    }
    expect(createMark).not.toHaveBeenCalled()
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
  })
})

describe('delegar pendência', () => {
  beforeEach(async () => {
    const meta = { icon: '', models: [''], efforts: ['auto'], permissions: [], slashSource: 'protocol' as const, slashCommands: [] }
    useStore.setState({
      engines: [{ ...meta, id: 'claude', label: 'Claude Code' }, { ...meta, id: 'codex', label: 'Codex' },
        { ...meta, id: 'kimi', label: 'Kimi', available: false }],
      projects: [1, 2, 3].map(id => ({ id, name: id === 1 ? 'Origem' : 'Aplicação', path: '/tmp/' + id,
        icon: '', color: '', engines: ['claude', 'codex', 'kimi'] })),
      sessions: { c1: sess({tabId:'origem'}), c2: sess({ projectId: 2, localId: 'c2', status: 'working' }),
        c3: sess({ projectId: 3, localId: 'c3', status: 'in_terminal' }) },
    })
    await abre(andamento())
    fireEvent.click(screen.getByRole('checkbox', { name: ITEM }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delegar…' }))
  })

  it('delegação registrada encerra a visita só após a confirmação',async()=>{
    const {visitWaiting,useJourney,resetJourney}=await import('../decisionFlow')
    const {decisionRows}=await import('../decisionQueue')
    const p=andamento({waiting:[ITEM,'Seguinte']})
    act(()=>{
      useStore.setState({authStatus:'ready',view:'chat',me:{id:1,isAdmin:true} as never})
      useStore.getState().setProgress(1,'claude',p)
      useStore.getState().setMarks(1,'claude',[])
      visitWaiting(decisionRows(useStore.getState()).find(d=>d.preview===ITEM)!)
    })
    let done!:(v:{id:number})=>void
    vi.mocked(delegateWaiting).mockReturnValue(new Promise(resolve=>{done=resolve}))
    fireEvent.click(screen.getByRole('radio',{name:/#3.*Codex/}))
    fireEvent.click(screen.getByRole('button',{name:'Delegar'}))
    expect(useStore.getState().view).toBe('chat')
    await act(async()=>done({id:81}))
    expect(useStore.getState().view).toBe('dashboard')
    expect(useJourney.getState().notice).toBe('next')
    resetJourney()
  })

  it('filtra terminal e engine, desambigua homônimos e exige destino explícito', async () => {
    const send = screen.getByRole('button', { name: 'Delegar' }) as HTMLButtonElement
    expect(send.disabled).toBe(true)
    expect(screen.getAllByRole('radio')).toHaveLength(4)
    expect(screen.queryByRole('radio', { name: /Origem.*Claude/ })).toBeNull()
    expect(screen.queryByRole('radio', { name: /#3.*Claude/ })).toBeNull()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'aplicacao codex' } })
    expect(screen.getAllByRole('radio')).toHaveLength(2)
    fireEvent.click(screen.getByRole('radio', { name: /#3.*Codex/ }))
    expect(screen.getByRole('status').textContent).toContain('fila')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Verifique a pasta dist.' } })
    vi.mocked(delegateWaiting).mockResolvedValue({ id: 81, note: 'offline' })
    fireEvent.click(send)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(delegateWaiting).toHaveBeenCalledWith({
      fromProjectId: 1, fromEngine: 'claude', fromTabId:'origem', toProjectName: '@[Aplicação]:3#codex', toEngine: 'codex',
      waitingItem: ITEM, description: expect.stringContaining('Verifique a pasta dist.'),
    })
    expect(vi.mocked(delegateWaiting).mock.calls[0][0].description).toContain('> ' + ITEM)
    expect(createMark).not.toHaveBeenCalled()
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
    act(() => useStore.getState().setMarks(1, 'claude', [{ ...feitoDoAgente(), delegatedTaskId: 81,
      delegatedProjectId: 3, delegatedEngine: 'codex' }]))
    expect(screen.getByText('Tarefa #81 · Aplicação #3 · Codex')).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('permite outra engine local e preserva a escolha se o orquestrador recusar', async () => {
    vi.mocked(delegateWaiting).mockResolvedValue({ refused: true, message: 'limite' })
    const radio = screen.getByRole('radio', { name: /Origem.*Codex/ }) as HTMLInputElement
    fireEvent.click(radio)
    fireEvent.click(screen.getByRole('button', { name: 'Delegar' }))
    expect((await screen.findByRole('alert')).textContent).toContain('limite')
    expect(delegateWaiting).toHaveBeenCalledWith(expect.objectContaining({ toProjectName: '@[Origem]:1#codex' }))
    expect(radio.checked).toBe(true)
    expect(createMark).not.toHaveBeenCalled()
  })
})

describe('cartão Esperando você: Aprovar e Aprovar todos', () => {
  const OUTRO = 'Publicar as notas'
  const TERCEIRO = 'Rodar os testes.'

  it('a caixinha agrupa conclusão, decisão e consultas', async () => {
    await abre(andamento())
    fireEvent.click(screen.getByRole('checkbox', { name: ITEM }))
    expect(screen.getAllByRole('separator')).toHaveLength(3)
    expect(screen.getAllByRole('menuitem').map((b) => b.textContent)).toEqual([
      'Feito', 'Feito e avisar', 'Aprovar', 'Aprovar com condições…', 'Negar', 'Responder…',
      'Verificar automaticamente', 'Continuar sem isso', 'Delegar…', 'Pedir alternativa',
      'Explicar no chat principal', 'Avaliar impacto (/btw)', 'Explicar na lateral (/btw)',
    ])
  })

  it('"Aprovar" marca o item e depois manda "Aprovado: <item>. Pode executar." pelo Enter', async () => {
    let grava!: (m: OperatorMark) => void
    vi.mocked(createMark).mockReturnValue(new Promise((r) => { grava = r }))
    await abre(andamento())
    fireEvent.click(screen.getByRole('checkbox', { name: ITEM }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Aprovar' }))
    expect(createMark).toHaveBeenCalledWith(1, {
      engine: 'claude', engineSessionId: null, pos: null, quote: ITEM, prefix: '', suffix: '',
      origin: 'agent_waiting', state: 'done',
    })
    // A marca ainda não voltou do servidor: nada enviado.
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
    await act(async () => { grava(feitoDoAgente()) })
    expect(useStore.getState().fieldRequests.c1)
      .toMatchObject({ kind: 'send', text: `Aprovado: ${ITEM}. Pode executar.`, mode: 'enter' })
  })

  it('"Aprovar" com o terminal parado: desligado, com o motivo, e nada marcado nem enviado', async () => {
    useStore.setState({ sessions: { c1: sess({ status: 'stopped' }) } })
    await abre(andamento())
    fireEvent.click(screen.getByRole('checkbox', { name: ITEM }))
    const aprovar = screen.getByRole('menuitem', { name: 'Aprovar' })
    expect(aprovar.getAttribute('aria-disabled')).toBe('true')
    expect(aprovar.getAttribute('title')).toBe('Este terminal não está recebendo mensagens')
    fireEvent.click(aprovar)
    expect(createMark).not.toHaveBeenCalled()
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
  })

  it('"Aprovar" com o terminal parado enquanto a marca gravava: mostra o motivo e não envia', async () => {
    let grava!: (m: OperatorMark) => void
    vi.mocked(createMark).mockReturnValue(new Promise((r) => { grava = r }))
    await abre(andamento())
    fireEvent.click(screen.getByRole('checkbox', { name: ITEM }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Aprovar' }))
    useStore.setState({ sessions: { c1: sess({ status: 'stopped' }) } })
    await act(async () => { grava(feitoDoAgente()) })
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
    expect(screen.getByRole('alert').textContent).toBe(
      'Marcado como feito, mas a aprovação não foi enviada: Este terminal não está recebendo mensagens')
  })

  it('"Aprovar todos" não aparece com 0 ou 1 item do agente aberto', async () => {
    await abre(null, [marca(), marca({ quote: 'outra minha' })])
    expect(screen.queryByRole('button', { name: 'Aprovar todos' })).toBeNull()
    cleanup()
    await abre(andamento(), [marca()])
    expect(screen.queryByRole('button', { name: 'Aprovar todos' })).toBeNull()
    cleanup()
    // Dois do agente, mas um já feito: sobra um aberto.
    await abre(andamento({ waiting: [ITEM, OUTRO] }), [feitoDoAgente(OUTRO)])
    expect(screen.queryByRole('button', { name: 'Aprovar todos' })).toBeNull()
    cleanup()
    await abre(andamento({ waiting: [ITEM, OUTRO] }))
    expect(screen.getByRole('button', { name: 'Aprovar todos' })).toBeTruthy()
  })

  it('"Aprovar todos" com 3 abertos e 1 feito: marca os 3 e manda uma mensagem com eles, na ordem do cartão', async () => {
    const FEITO = 'Já resolvido'
    const { vistos, fim } = envios()
    await abre(andamento({ waiting: [ITEM, FEITO, OUTRO, TERCEIRO] }), [feitoDoAgente(FEITO), marca()])
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar todos' }))
    await waitFor(() => expect(vistos).toHaveLength(1))
    expect(vi.mocked(createMark).mock.calls.map(([, m]) => [m.quote, m.origin, m.state])).toEqual([
      [ITEM, 'agent_waiting', 'done'], [OUTRO, 'agent_waiting', 'done'], [TERCEIRO, 'agent_waiting', 'done'],
    ])
    expect(vistos[0]).toMatchObject({
      text: `Aprovado, pode executar:\n- ${ITEM}\n- ${OUTRO}\n- ${TERCEIRO}`, mode: 'enter',
    })
    fim()
  })

  it('"Aprovar todos" com falha numa das marcas: nada enviado, o erro aparece e a marca já gravada é desfeita', async () => {
    const { vistos, fim } = envios()
    const primeira = feitoDoAgente()
    vi.mocked(createMark)
      .mockResolvedValueOnce(primeira)
      .mockRejectedValueOnce(new Error('servidor fora'))
      .mockResolvedValue(feitoDoAgente(TERCEIRO))
    await abre(andamento({ waiting: [ITEM, OUTRO, TERCEIRO] }))
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar todos' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent)
      .toBe('Não deu para atualizar a pendência: servidor fora'))
    await act(async () => {})
    expect(vistos).toHaveLength(0)
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
    // Parou no item que falhou; o feito do primeiro volta, para ele não ficar feito sem aprovação enviada.
    expect(createMark).toHaveBeenCalledTimes(2)
    expect(deleteMark).toHaveBeenCalledWith(1, primeira.id)
    fim()
  })

  it('"Aprovar todos" com falha numa marca e também ao desfazer: o alerta diz que itens ficaram marcados', async () => {
    const { vistos, fim } = envios()
    vi.mocked(createMark)
      .mockResolvedValueOnce(feitoDoAgente())
      .mockRejectedValueOnce(new Error('servidor fora'))
    vi.mocked(deleteMark).mockRejectedValue(new Error('ainda fora'))
    await abre(andamento({ waiting: [ITEM, OUTRO] }))
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar todos' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(
      'Não deu para atualizar a pendência: servidor fora. Os itens já marcados ficaram como feitos, sem a aprovação enviada.'))
    expect(vistos).toHaveLength(0)
    fim()
  })

  it('"Aprovar todos" com o terminal parado: desligado, com o motivo, e nada marcado nem enviado', async () => {
    useStore.setState({ sessions: { c1: sess({ status: 'stopped' }) } })
    await abre(andamento({ waiting: [ITEM, OUTRO] }))
    const todos = screen.getByRole('button', { name: 'Aprovar todos' })
    expect(todos.getAttribute('aria-disabled')).toBe('true')
    expect(todos.getAttribute('title')).toBe('Este terminal não está recebendo mensagens')
    // Toque não tem hover: o clique mostra o motivo na linha de alerta do cartão.
    fireEvent.click(todos)
    await act(async () => {})
    expect(screen.getByRole('alert').textContent).toBe('Este terminal não está recebendo mensagens')
    expect(createMark).not.toHaveBeenCalled()
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
  })

  it('"Aprovar todos" com o terminal parado enquanto as marcas gravavam: mostra o motivo e não envia', async () => {
    let grava!: (m: OperatorMark) => void
    vi.mocked(createMark)
      .mockResolvedValueOnce(feitoDoAgente())
      .mockReturnValueOnce(new Promise((r) => { grava = r }))
    await abre(andamento({ waiting: [ITEM, OUTRO] }))
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar todos' }))
    await waitFor(() => expect(createMark).toHaveBeenCalledTimes(2))
    useStore.setState({ sessions: { c1: sess({ status: 'stopped' }) } })
    await act(async () => { grava(feitoDoAgente(OUTRO)) })
    expect(useStore.getState().fieldRequests.c1).toBeUndefined()
    expect(screen.getByRole('alert').textContent).toBe(
      'Marcado como feito, mas a aprovação não foi enviada: Este terminal não está recebendo mensagens')
  })

  it('"Aprovar todos": só parte das marcas chegou ao store, o botão segue esperando', async () => {
    await abre(andamento({ waiting: [ITEM, OUTRO, TERCEIRO] }))
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar todos' }))
    await waitFor(() => expect(useStore.getState().fieldRequests.c1).toBeDefined())
    // Chegou só a primeira: dois seguem abertos e o botão continua lá, mas ocupado.
    act(() => useStore.getState().setMarks(1, 'claude', [feitoDoAgente()]))
    const todos = screen.getByRole('button', { name: 'Aprovar todos' }) as HTMLButtonElement
    expect(todos.disabled).toBe(true)
    fireEvent.click(todos)
    await act(async () => {})
    expect(createMark).toHaveBeenCalledTimes(3)
    act(() => useStore.getState().setMarks(1, 'claude', [feitoDoAgente(), feitoDoAgente(OUTRO), feitoDoAgente(TERCEIRO)]))
    expect(screen.queryByRole('button', { name: 'Aprovar todos' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Feitos (3)' })).toBeTruthy()
  })

  it('"Aprovar todos" concluído: desmarcar um dos itens logo depois não trava o cartão', async () => {
    await abre(andamento({ waiting: [ITEM, OUTRO] }))
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar todos' }))
    await waitFor(() => expect(useStore.getState().fieldRequests.c1).toBeDefined())
    const feito = feitoDoAgente()
    act(() => useStore.getState().setMarks(1, 'claude', [feito, feitoDoAgente(OUTRO)]))
    fireEvent.click(screen.getByRole('button', { name: 'Feitos (2)' }))
    fireEvent.click(screen.getByRole('checkbox', { name: ITEM }))
    await waitFor(() => expect(deleteMark).toHaveBeenCalledWith(1, feito.id))
    await act(async () => {})
    // A lista sem a marca chega: o item volta aberto e o cartão aceita cliques (dentro dos 5 s).
    act(() => useStore.getState().setMarks(1, 'claude', [feitoDoAgente(OUTRO)]))
    expect((screen.getByRole('checkbox', { name: ITEM }) as HTMLInputElement).disabled).toBe(false)
  })

  it('clique duplo em "Aprovar todos" não duplica marcas nem mensagem', async () => {
    const { vistos, fim } = envios()
    await abre(andamento({ waiting: [ITEM, OUTRO] }))
    const todos = screen.getByRole('button', { name: 'Aprovar todos' })
    fireEvent.click(todos)
    fireEvent.click(todos)
    await waitFor(() => expect(vistos).toHaveLength(1))
    await act(async () => {})
    // O servidor respondeu, mas as marcas (WebSocket) ainda não chegaram: o botão espera.
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar todos' }))
    await act(async () => {})
    expect(createMark).toHaveBeenCalledTimes(2)
    expect(vistos).toHaveLength(1)
    fim()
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
    useColumnStore.setState({ phone: true })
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

it('voltando à lista só avança após aceitar a mensagem condicional exata',async()=>{
  const {visitWaiting,useJourney}=await import('../decisionFlow')
  const {decisionRows}=await import('../decisionQueue')
  const p=andamento({waiting:[ITEM,'Seguinte']})
  useStore.setState({projects:[{id:1,name:'App',color:'',path:'',icon:''}],view:'chat',authStatus:'ready'})
  useStore.getState().setProgress(1,'claude',p)
  useStore.getState().setMarks(1,'claude',[])
  const [first,next]=decisionRows(useStore.getState())
  visitWaiting(first)
  await abre(p)
  expect(screen.getByText('Voltar às decisões')).toBeTruthy()
  fireEvent.click(screen.getByRole('checkbox',{name:ITEM}))
  fireEvent.click(screen.getByRole('menuitem',{name:'Aprovar com condições…'}))
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Somente no laboratório.'}})
  fireEvent.click(screen.getByText('Enviar aprovação'))
  await waitFor(()=>expect(createMark).toHaveBeenCalledWith(1,expect.objectContaining({waitingRevision:p.updatedAt,decision:'conditional'})))
  const message=useStore.getState().fieldRequests.c1
  expect(message?.text).toContain('Somente no laboratório.')
  expect(useStore.getState().view).toBe('chat')
  if (message?.kind==='send') act(()=>message.receipt?.('confirmed'))
  expect(useStore.getState().view).toBe('dashboard')
  expect(useJourney.getState().current).toBe(next.id)
})

it.each(['geração','acesso'])('não leva a aprovação tardia a outro destino após troca de %s',async motivo=>{
  const {visitWaiting,useJourney}=await import('../decisionFlow')
  const {decisionRows}=await import('../decisionQueue')
  const p=andamento()
  const {resetJourney}=await import('../decisionFlow')
  resetJourney()
  useStore.setState({projects:[{id:1,name:'App',color:'',path:'',icon:''}],view:'chat',authStatus:'ready',
    me:{id:2,isAdmin:false,projectIds:[1]} as never})
  useStore.getState().setProgress(1,'claude',p)
  useStore.getState().setMarks(1,'claude',[])
  visitWaiting(decisionRows(useStore.getState())[0])
  await abre(p)
  let ok!:(m:OperatorMark)=>void
  vi.mocked(createMark).mockReturnValue(new Promise(r=>{ok=r}))
  fireEvent.click(screen.getByRole('checkbox',{name:ITEM}))
  fireEvent.click(screen.getByRole('menuitem',{name:'Feito e avisar'}))
  expect(createMark).toHaveBeenCalledOnce()
  await act(async()=>{
    if (motivo==='geração') useStore.setState({sessions:{c1:sess({generation:'nova'})}})
    else useStore.setState({me:{id:2,isAdmin:false,projectIds:[]} as never})
    ok(feitoDoAgente())
  })
  expect(useStore.getState().fieldRequests.c1).toBeUndefined()
  expect(useJourney.getState().visit).toBeUndefined()
})
