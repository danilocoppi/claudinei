import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

vi.mock('../api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api')>()
  return { ...real, wakeRequest: vi.fn(async () => ({ ok: true })) }
})

import * as api from '../api'
import i18n from '../i18n'
import { WakeRequestCard, WakeRequestCards } from '../components/WakeRequestCard'
import { lastUsedLabel } from '../lastUsed'
import { useStore, progressKey } from '../store'
import type { EngineMeta, Project, TerminalState, WakeCard } from '../types'

/**
 * O cartão "B está offline. Posso acordar?" no terminal A que mandou o pedido.
 * Ver docs/superpowers/specs/2026-12-22-acordar-terminal-offline-design.md.
 */

/** Data do SQLite (UTC, sem fuso), `days` dias atrás. */
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 19).replace('T', ' ')

const engineOf = (id: string, o: Partial<WakeCard['engines'][number]> = {}): WakeCard['engines'][number] =>
  ({ id, lastUsedAt: null, blocked: null, operatorMessages: 0, goal: false, taskResults: 0, ...o })

const cardOf = (o: Partial<WakeCard> = {}): WakeCard => ({
  projectId: 2, projectName: 'Agencia-IA', suggested: 'codex',
  engines: [engineOf('claude'), engineOf('codex', { lastUsedAt: daysAgo(3), operatorMessages: 2 })],
  requests: [
    { id: 7, kind: 'task', excerpt: 'Revise o contrato' },
    { id: 8, kind: 'question', excerpt: 'Qual a porta?' },
  ],
  otherRequests: 1, error: null, ...o,
})

const put = (...cards: WakeCard[]) => {
  const state: TerminalState = {
    projectId: 1, engine: 'claude', autostart: false, autoResume: false, interruption: null,
    autoResumeLimit: false, usageLimit: null, taskResults: [], taskResultsHeld: false, goal: null, wakeRequests: cards,
  }
  useStore.setState({ terminalStates: { [progressKey(1, 'claude')]: state } })
}
const show = () => render(<WakeRequestCards projectId={1} engine="claude" />)
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const select = () => screen.getByRole('combobox', { name: 'Motor' }) as HTMLSelectElement

const project = (id: number, name: string): Project => ({ id, name, path: `/p${id}`, color: '', icon: '' })

beforeEach(() => {
  vi.mocked(api.wakeRequest).mockReset().mockResolvedValue({ ok: true })
  useStore.setState({
    projects: [project(1, 'Origem'), project(2, 'Agencia-IA'), project(3, 'Outro')],
    engines: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }] as EngineMeta[],
    terminalStates: {}, sessions: {},
  })
})
afterEach(() => { cleanup() })

describe('cartão do terminal offline', () => {
  it('mostra o B, o último motor, os pedidos e o que mais vai receber', () => {
    put(cardOf())
    show()
    expect(screen.getByRole('status')).toBeTruthy()
    expect(screen.getByText('Agencia-IA está offline. Posso acordar?')).toBeTruthy()
    expect(screen.getByText('Último motor: Codex, usado há 3 dias')).toBeTruthy()
    expect(screen.getByText('Tarefa #7: "Revise o contrato"')).toBeTruthy()
    expect(screen.getByText('Pergunta #8: "Qual a porta?"')).toBeTruthy()
    expect(screen.getByText('Vai receber também: 2 mensagens suas, 1 outro pedido de agente')).toBeTruthy()
    expect([...select().options].map((o) => o.textContent)).toEqual(['Claude Code · sem uso recente', 'Codex · há 3 dias'])
    expect(select().value).toBe('codex')
  })

  it('o que mais vai receber, na ordem da entrega, segue o motor escolhido', () => {
    put(cardOf({ engines: [engineOf('claude', { taskResults: 1 }), engineOf('codex', { operatorMessages: 2, taskResults: 3, goal: true })] }))
    show()
    const also = () => screen.getByText(/^Vai receber também/).textContent
    expect(also()).toBe('Vai receber também: 2 mensagens suas, 3 resultados de tarefas, 1 outro pedido de agente, a continuação do objetivo (/goal)')
    fireEvent.change(select(), { target: { value: 'claude' } })
    expect(also()).toBe('Vai receber também: 1 resultado de tarefa, 1 outro pedido de agente')
  })

  it('só o objetivo a continuar já basta para a linha; nos três idiomas', async () => {
    put(cardOf({ engines: [engineOf('codex', { goal: true, taskResults: 1 })], otherRequests: 0 }))
    show()
    for (const [lng, text] of [
      ['en', 'It will also receive: 1 task result, the next turns of its goal (/goal)'],
      ['es', 'También recibirá: 1 resultado de tarea, la continuación del objetivo (/goal)'],
      ['pt-BR', 'Vai receber também: 1 resultado de tarefa, a continuação do objetivo (/goal)'],
    ]) {
      await act(async () => { await i18n.changeLanguage(lng) })
      expect(screen.getByText(text)).toBeTruthy()
    }
    act(() => put(cardOf({ engines: [engineOf('codex', { goal: true })], otherRequests: 0 })))
    expect(screen.getByText('Vai receber também: a continuação do objetivo (/goal)')).toBeTruthy()
  })

  it('sem nada a mais para receber, a linha não aparece; motor sem uso registrado diz isso', () => {
    put(cardOf({ engines: [engineOf('codex')], otherRequests: 0 }))
    show()
    expect(screen.queryByText(/Vai receber também/)).toBeNull()
    expect(screen.getByText('Motor: Codex (sem uso recente)')).toBeTruthy()
  })

  it('sem cartão, ou com um estado de servidor antigo sem o campo: nada na tela', () => {
    put()
    const { container } = show()
    expect(container.innerHTML).toBe('')
    const state = useStore.getState().terminalStates['1:claude']
    act(() => useStore.setState({ terminalStates: { '1:claude': { ...state, wakeRequests: undefined as never } } }))
    expect(container.innerHTML).toBe('')
  })

  it('nome e trecho saem como texto puro', () => {
    put(cardOf({ projectName: '<b>B</b>', requests: [{ id: 7, kind: 'task', excerpt: '**x** <img src=y> $t(common.close) {{id}} $&' }] }))
    const { container } = show()
    expect(screen.getByText('<b>B</b> está offline. Posso acordar?')).toBeTruthy()
    expect(screen.getByText('Tarefa #7: "**x** <img src=y> $t(common.close) {{id}} $&"')).toBeTruthy()
    expect(container.querySelector('b, strong, img')).toBeNull()
  })

  it('Acordar manda os ids listados e o motor escolhido', async () => {
    put(cardOf({ suggested: 'claude', revision: 'v1' }))
    show()
    fireEvent.change(select(), { target: { value: 'codex' } })
    fireEvent.click(button('Acordar e enviar'))
    expect(api.wakeRequest).toHaveBeenCalledWith(1, 'claude', { projectId: 2, action: 'wake', ids: [7, 8], engine: 'codex', revision: 'v1' })
    await waitFor(() => expect(button('Acordar e enviar').disabled).toBe(false))
  })

  it('Deixar na fila e Cancelar mandam a própria ação, sem motor', async () => {
    put(cardOf())
    show()
    fireEvent.click(button('Deixar na fila'))
    expect(api.wakeRequest).toHaveBeenLastCalledWith(1, 'claude', { projectId: 2, action: 'leave', ids: [7, 8] })
    await waitFor(() => expect(button('Cancelar').disabled).toBe(false))
    fireEvent.click(button('Cancelar'))
    expect(api.wakeRequest).toHaveBeenLastCalledWith(1, 'claude', { projectId: 2, action: 'cancel', ids: [7, 8] })
    await waitFor(() => expect(button('Cancelar').disabled).toBe(false))
  })

  it('com a chamada em andamento, nenhum botão manda de novo', async () => {
    let finish = (_v: { ok: true }) => {}
    vi.mocked(api.wakeRequest).mockReturnValue(new Promise((r) => { finish = r }))
    put(cardOf())
    show()
    for (const name of ['Acordar e enviar', 'Acordar e enviar', 'Deixar na fila', 'Cancelar']) fireEvent.click(button(name))
    expect(select().disabled).toBe(true)
    expect(api.wakeRequest).toHaveBeenCalledTimes(1)
    await act(async () => finish({ ok: true }))
    expect(button('Acordar e enviar').disabled).toBe(false)
  })

  it('um motor só: sem seletor', () => {
    put(cardOf({ engines: [engineOf('codex', { lastUsedAt: daysAgo(3) })] }))
    show()
    expect(screen.queryByRole('combobox')).toBeNull()
    fireEvent.click(button('Acordar e enviar'))
    expect(api.wakeRequest).toHaveBeenCalledWith(1, 'claude', { projectId: 2, action: 'wake', ids: [7, 8], engine: 'codex' })
  })

  it('motor no limite: motivo à vista e Acordar desligado; trocar de motor liga', () => {
    put(cardOf({ engines: [engineOf('claude', { blocked: 'interrupted' }), engineOf('codex', { lastUsedAt: daysAgo(3), blocked: 'usage_limit', operatorMessages: 2 }), engineOf('kimi')] }))
    show()
    expect(screen.getByText('Codex: no limite de uso')).toBeTruthy()
    expect(button('Acordar e enviar').disabled).toBe(true)
    expect(button('Deixar na fila').disabled).toBe(false)
    fireEvent.change(select(), { target: { value: 'claude' } })
    expect(screen.getByText('Claude Code: com trabalho interrompido')).toBeTruthy()
    expect(button('Acordar e enviar').disabled).toBe(true)
    fireEvent.change(select(), { target: { value: 'kimi' } })
    expect(button('Acordar e enviar').disabled).toBe(false)
    expect(screen.queryByText(/: no limite de uso|: com trabalho/)).toBeNull()
    // As mensagens do operador são as da fila do motor escolhido.
    expect(screen.getByText('Vai receber também: 1 outro pedido de agente')).toBeTruthy()
  })

  it('a escolha manual sobrevive a uma republicação; se o motor sai da lista, volta o sugerido', () => {
    put(cardOf())
    show()
    fireEvent.change(select(), { target: { value: 'claude' } })
    act(() => put(cardOf({ otherRequests: 4 })))
    expect(select().value).toBe('claude')
    act(() => put(cardOf({ engines: [engineOf('codex'), engineOf('kimi')] })))
    expect(select().value).toBe('codex')
  })

  it('nenhum motor instalado: motivo e Acordar desligado, Cancelar ligado', () => {
    put(cardOf({ suggested: null, engines: [] }))
    show()
    expect(screen.getByText('Nenhum motor deste terminal está instalado.')).toBeTruthy()
    expect(button('Acordar e enviar').disabled).toBe(true)
    expect(button('Cancelar').disabled).toBe(false)
  })

  it('aviso restrito não sugere que falta instalar o motor nem permite decidir', () => {
    put(cardOf({ restricted: true, suggested: null, engines: [] }))
    show()
    expect(screen.getByText('Pedido pendente em um terminal com acesso restrito.')).toBeTruthy()
    expect(screen.queryByText(/offline/i)).toBeNull()
    expect(screen.queryByText('Nenhum motor deste terminal está instalado.')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('sem acesso ao B: cartão sem botões', () => {
    useStore.setState({ projects: [project(1, 'Origem')] })
    put(cardOf())
    show()
    expect(screen.getByText('Agencia-IA está offline. Posso acordar?')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('erro da chamada e o error do cartão aparecem; o botão volta a funcionar', async () => {
    vi.mocked(api.wakeRequest).mockRejectedValueOnce(new Error('Estes pedidos já foram entregues.'))
    put(cardOf({ error: 'spawn codex ENOENT' }))
    show()
    expect(screen.getByText('Não subiu: spawn codex ENOENT')).toBeTruthy()
    fireEvent.click(button('Cancelar'))
    expect(await screen.findByText('Estes pedidos já foram entregues.')).toBeTruthy()
    expect(button('Acordar e enviar').disabled).toBe(false)
    fireEvent.click(button('Acordar e enviar'))
    expect(api.wakeRequest).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(screen.queryByText('Estes pedidos já foram entregues.')).toBeNull())
  })

  it('a subida que falha chega pela chamada e pelo cartão: o motivo aparece uma vez, no idioma da tela', async () => {
    const err = Object.assign(new Error('A pasta não existe: /x'), { code: 'directory_missing', serverError: 'pasta inexistente: /x' })
    vi.mocked(api.wakeRequest).mockRejectedValueOnce(err)
    put(cardOf())
    const { container } = show()
    fireEvent.click(button('Acordar e enviar'))
    await screen.findByText('A pasta não existe: /x')
    act(() => put(cardOf({ error: 'pasta inexistente: /x' })))
    expect([...container.querySelectorAll('.restart-notice__error')].map((e) => e.textContent)).toEqual(['Não subiu: A pasta não existe: /x'])
  })

  it('dois terminais B: dois cartões', () => {
    put(cardOf(), cardOf({ projectId: 3, projectName: 'Outro', requests: [{ id: 9, kind: 'task', excerpt: 'x' }] }))
    show()
    expect(screen.getAllByRole('status')).toHaveLength(2)
    const outro = screen.getByRole('group', { name: 'Outro está offline. Posso acordar?' })
    fireEvent.click(within(outro).getByRole('button', { name: 'Cancelar' }))
    expect(api.wakeRequest).toHaveBeenCalledWith(1, 'claude', { projectId: 3, action: 'cancel', ids: [9] })
  })

  it('as recusas do servidor têm tradução nos três idiomas', () => {
    for (const lng of ['en', 'es', 'pt-BR']) {
      for (const code of ['wake_gone', 'wake_engine_blocked', 'wake_engine_unavailable', 'already_delivered']) {
        expect(i18n.exists(`serverErrors.${code}`, { lng, fallbackLng: [] }), `${code} em ${lng}`).toBe(true)
      }
    }
  })
})

describe('lastUsedLabel', () => {
  const now = Date.parse('2026-12-22T12:00:00Z')
  it.each([
    ['2026-12-22 11:59:50', 'há 1 minuto'],
    ['2026-12-22 11:15:00', 'há 45 minutos'],
    ['2026-12-22 07:00:00', 'há 5 horas'],
    ['2026-12-21 11:00:00', 'há 1 dia'],
    ['2026-12-19 12:00:00', 'há 3 dias'],
    ['2026-10-20 12:00:00', 'há 2 meses'],
    ['2024-12-01 12:00:00', 'há 2 anos'],
    ['2026-12-19T12:00:00.000Z', 'há 3 dias'],
    // Relógio do servidor à frente do navegador: nunca "em 5 minutos".
    ['2026-12-22 12:05:00', 'há 1 minuto'],
  ])('%s → %s', (iso, label) => { expect(lastUsedLabel(iso, 'pt-BR', now)).toBe(label) })

  it('segue o idioma da tela', () => {
    expect(lastUsedLabel('2026-12-19 12:00:00', 'en', now)).toBe('3 days ago')
    expect(lastUsedLabel('2026-12-19 12:00:00', 'es', now)).toBe('hace 3 días')
  })
})

it('indica o motor de origem como padrão e separa a escolha explícita do mesmo destino', () => {
  put(cardOf({ suggested: 'claude' }), cardOf({ requestedEngine: 'codex', engines: [engineOf('codex')] }))
  show()
  expect(screen.getByText('Mesmo motor da origem · Claude Code')).toBeTruthy()
  expect(select().value).toBe('claude')
  expect(screen.getByText('Agencia-IA · Codex está offline. Posso acordar?')).toBeTruthy()
})

it('lê o cartão de despertar da aba ativa', () => {
  put(cardOf())
  const state = useStore.getState().terminalStates['1:claude']
  useStore.setState({
    sessions: {x: {localId:'x',projectId:1,engine:'claude',extraTab:true,tabId:'b'} as any}, activeLocalId:'x',
    terminalStates:{'1:claude':state,'1:claude:b':{...state,tabId:'b',wakeRequests:[cardOf({projectName:'Outro',projectId:3})]}},
  })
  show()
  expect(screen.getByText('Outro está offline. Posso acordar?')).toBeTruthy()
})

it('os pedidos HTTP de continuar, dispensar e acordar usam a aba do solicitante',async()=>{
  const real=await vi.importActual<typeof import('../api')>('../api')
  useStore.setState({activeLocalId:'x',sessions:{x:{localId:'x',projectId:1,engine:'claude',tabId:'extra',extraTab:true} as any}})
  const fetch=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json({ok:true}))
  try {
    await real.continueTaskResults(1,'claude')
    await real.dismissTaskResults(1,'claude')
    await real.wakeRequest(1,'claude',{projectId:2,action:'wake',ids:[7]})
    expect(fetch.mock.calls.map(([url])=>url)).toEqual(['task-results/continue','task-results','wake-request']
      .map(path=>'/api/projects/1/terminals/claude/'+path+'?tabId=extra'))
  } finally {fetch.mockRestore()}
})

it('a decisão usa a aba exata e só dispensa o conjunto inteiro de pedidos',async()=>{
  const receipt=vi.fn()
  const card=cardOf({revision:'atual'})
  render(<WakeRequestCard card={card} from={{projectId:1,engine:'claude',tabId:'outra'}} decide={()=>receipt}/>)
  vi.mocked(api.wakeRequest).mockResolvedValueOnce({cancelled:[7],delivered:[8]})
  fireEvent.click(button('Cancelar'))
  await waitFor(()=>expect(receipt).toHaveBeenCalledWith('elsewhere'))
  expect(api.wakeRequest).toHaveBeenCalledWith(1,'claude',expect.objectContaining({revision:'atual',ids:[7,8]}),'outra')
  vi.mocked(api.wakeRequest).mockResolvedValueOnce({cancelled:[8,7],delivered:[]})
  fireEvent.click(button('Cancelar'))
  await waitFor(()=>expect(receipt).toHaveBeenLastCalledWith('dismissed'))
})
