import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, act, waitFor } from '@testing-library/react'

// Só a fila é falsa: o upload segue pelo fetch (espionado nos testes que precisam).
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  addToQueue: vi.fn(),
}))
vi.mock('../speech/recorder', () => ({
  micSupported: () => true,
  startMicCapture: vi.fn(async () => ({ stop: () => new Float32Array(1000).fill(0.1) })), // RMS saudável
}))

import { ChatInput } from '../components/ChatInput'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import { useRefChips } from '../chat/refChips'
import { DEFAULT_APPEARANCE } from '../appearance'
import { addToQueue } from '../api'
import { startMicCapture } from '../speech/recorder'
import type { MicDeps } from '../components/MicButton'
import type { EngineMeta, OperatorQueue, SessionInfo } from '../types'

/**
 * A fila no campo: Alt+Enter enfileira em qualquer motor; com o agente
 * trabalhando, o Enter (e o botão Enviar) põe na fila em qualquer motor, e a
 * combinação de enviar (Ctrl+Enter) entra no turno atual no Claude e no Codex
 * (mensagem nova é ACRÉSCIMO, nunca cancelamento). Kimi e OpenCode recusam
 * mensagem no meio do turno: lá até a combinação vai para a fila. Com o agente
 * livre, o Enter manda na hora.
 */

const CLAUDE: EngineMeta = {
  id: 'claude', label: 'Claude Code', icon: 'claude', models: [''], efforts: ['auto'],
  permissions: ['default'], slashSource: 'protocol', slashCommands: [], midTurnInput: true,
}
const KIMI: EngineMeta = {
  id: 'kimi', label: 'Kimi', icon: 'kimi', models: [''], efforts: ['auto'],
  permissions: [], slashSource: 'none', slashCommands: [],
}
const sess = (localId: string, engine: string, status: SessionInfo['status'] = 'working'): SessionInfo =>
  ({ localId, projectId: 1, status, engineSessionId: 'c', updatedAt: 'x', engine })

const fila = (engine: string, o: Partial<OperatorQueue> = {}): OperatorQueue =>
  ({ projectId: 1, engine, items: [], paused: false, pauseReason: null, ...o })

let enviadas: any[]
const ws = { send: (m: any) => enviadas.push(m) } as never
const enfileirar = vi.mocked(addToQueue)

beforeEach(() => {
  enviadas = []
  localStorage.clear()
  useRefChips.setState({ chips: {} })
  enfileirar.mockReset()
  enfileirar.mockImplementation(async (projectId, engine, text, via) =>
    fila(engine, { items: [{ id: 7, text, createdAt: '2026-11-20 12:00:00', via }] }))
  useStore.setState({
    projects: [{ id: 1, name: 'Alpha', path: '/a', color: '#fff', icon: '📁' }],
    groups: [], sectors: [], schedules: [],
    sessions: { c1: sess('c1', 'claude'), k1: sess('k1', 'kimi') },
    chat: {}, unread: {}, streaming: {}, historyLoadedFor: {}, queues: {},
    view: 'chat', activeLocalId: 'c1', engines: [CLAUDE, KIMI], appearance: DEFAULT_APPEARANCE,
    authStatus:'ready', suspendedUser:undefined, me: { setupRequired: false, id: 1, username: 'u', isAdmin: true },
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const abrir = (localId: string, micDeps?: MicDeps) =>
  render(<WsContext.Provider value={ws}><ChatInput key={localId} localId={localId} disabled={false} micDeps={micDeps} /></WsContext.Provider>)
const campo = () => screen.getByRole('textbox') as HTMLTextAreaElement
const digitar = (texto: string) => fireEvent.change(campo(), { target: { value: texto } })
const altEnter = () => fireEvent.keyDown(campo(), { key: 'Enter', altKey: true })
const enter = () => fireEvent.keyDown(campo(), { key: 'Enter' })
const ctrlEnter = (alvo: Element = campo()) => fireEvent.keyDown(alvo, { key: 'Enter', code: 'Enter', ctrlKey: true })

describe('a fila no campo', () => {
  it('as opções explícitas dependem do motor e a interrupção exige confirmação', () => {
    const view = abrir('c1')
    digitar('ajuste')
    fireEvent.click(screen.getByText(/Orientar agora/))
    expect(enviadas).toHaveLength(1)
    view.unmount()
    abrir('k1')
    digitar('outra coisa')
    expect(screen.queryByText(/Orientar agora/)).toBeNull()
    fireEvent.click(screen.getByText(/Interromper e enviar/))
    fireEvent.click(screen.getByText('Cancelar'))
    expect(campo().value).toBe('outra coisa')
    expect(enfileirar).not.toHaveBeenCalled()
  })
  it('Alt+Enter no Claude trabalhando chama addToQueue e limpa o campo', async () => {
    abrir('c1')
    digitar('depois disso, rode os testes')
    expect(altEnter(), 'o Alt+Enter não pode virar quebra de linha').toBe(false)
    expect(enfileirar).toHaveBeenCalledWith(1, 'claude', 'depois disso, rode os testes', 'alt-enter')
    expect(campo().value).toBe('')
    // não entrou no turno atual
    expect(enviadas).toEqual([])
    // a resposta já atualiza a fila do terminal, sem esperar o WebSocket
    await waitFor(() => expect(useStore.getState().queues['1:claude']?.items.map((i) => i.id)).toEqual([7]))
  })

  it('Enter no Claude trabalhando vai para a fila (enter-busy) e limpa o campo', () => {
    abrir('c1')
    digitar('e confira o lint também')
    expect(enter(), 'o Enter não pode virar quebra de linha').toBe(false)
    // O Enter com o agente ocupado é o operador falando: sai como mensagem dele (pausa o goal).
    expect(enfileirar).toHaveBeenCalledWith(1, 'claude', 'e confira o lint também', 'enter-busy')
    expect(enviadas).toEqual([])
    expect(campo().value).toBe('')
  })

  it('Ctrl+Enter no Claude trabalhando entra no turno atual', () => {
    abrir('c1')
    digitar('e confira o lint também')
    ctrlEnter()
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: 'e confira o lint também' }])
    expect(enfileirar).not.toHaveBeenCalled()
    expect(campo().value).toBe('')
  })

  it('Ctrl+Enter de fora do campo no Claude trabalhando entra no turno', () => {
    abrir('c1')
    digitar('e rode os testes')
    expect(ctrlEnter(document.body)).toBe(false)
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: 'e rode os testes' }])
    expect(enfileirar).not.toHaveBeenCalled()
  })

  it('botão Enviar no Claude trabalhando vai para a fila', () => {
    abrir('c1')
    digitar('depois veja o build')
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    expect(enfileirar).toHaveBeenCalledWith(1, 'claude', 'depois veja o build', 'enter-busy')
    expect(enviadas).toEqual([])
  })

  it('Enter no Claude livre (idle, needs_attention) manda na hora', () => {
    for (const status of ['idle', 'needs_attention', 'starting'] as const) {
      enviadas = []
      useStore.setState({ sessions: { c1: sess('c1', 'claude', status) } })
      abrir('c1')
      digitar(`oi ${status}`)
      enter()
      expect(enviadas, status).toEqual([{ type: 'send_message', localId: 'c1', text: `oi ${status}` }])
      expect(enfileirar, status).not.toHaveBeenCalled()
      cleanup()
    }
  })

  it('placeholder trabalhando cita Enter e a combinação', () => {
    abrir('c1')
    expect(campo().placeholder).toContain('Enter põe na fila')
    expect(campo().placeholder).toContain('Ctrl+Enter entra no turno atual')
  })

  it('placeholder trabalhando sem atalho de enviar cita só o Enter', () => {
    const { keybindings } = useStore.getState()
    useStore.setState({ keybindings: { ...keybindings, resolved: { ...keybindings.resolved, 'chat.send': null } } })
    try {
      abrir('c1')
      expect(campo().placeholder).toBe('processando… Enter põe na fila')
    } finally { useStore.setState({ keybindings }) }
  })

  it('as etiquetas de "Conversar sobre" vão junto com o Enter na fila e voltam na recusa', async () => {
    enfileirar.mockRejectedValue(new Error('A fila já tem 20 mensagens.'))
    useRefChips.getState().add('c1', 'trecho citado')
    abrir('c1')
    digitar('explique isto')
    enter()
    expect(enfileirar).toHaveBeenCalledTimes(1)
    const [, , texto, via] = enfileirar.mock.calls[0]
    expect(via).toBe('enter-busy')
    expect(texto).toContain('trecho citado')
    expect(texto).toContain('explique isto')
    fireEvent.click(await screen.findByText('Pôr no campo'))
    expect(campo().value).toBe('explique isto')
    expect(useRefChips.getState().chips.c1?.length).toBe(1)
  })

  it('Enter no Kimi trabalhando vai para a fila', () => {
    abrir('k1')
    digitar('próximo passo')
    enter()
    // O Enter com o motor ocupado é o operador falando: sai como mensagem dele (pausa o goal).
    expect(enfileirar).toHaveBeenCalledWith(1, 'kimi', 'próximo passo', 'enter-busy')
    expect(enviadas).toEqual([])
    expect(campo().value).toBe('')
  })

  it('Alt+Enter no Kimi trabalhando é enfileirado de propósito', () => {
    abrir('k1')
    digitar('depois veja o lint')
    altEnter()
    expect(enfileirar).toHaveBeenCalledWith(1, 'kimi', 'depois veja o lint', 'alt-enter')
  })

  it('Enter no Kimi livre manda na hora, sem fila', () => {
    useStore.setState({ sessions: { k1: sess('k1', 'kimi', 'idle') } })
    abrir('k1')
    digitar('oi')
    enter()
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'k1', text: 'oi' }])
    expect(enfileirar).not.toHaveBeenCalled()
  })

  it('Alt+Enter com upload em andamento não faz nada', async () => {
    // upload que não termina: o token ainda não tem caminho
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}))
    abrir('c1')
    digitar('veja o anexo')
    fireEvent.paste(campo(), { clipboardData: { files: [new File(['x'], 'a.png', { type: 'image/png' })] } })
    await waitFor(() => expect(campo().placeholder).toMatch(/enviando anexo/))
    altEnter()
    expect(enfileirar).not.toHaveBeenCalled()
    expect(campo().value).toBe('veja o anexo')
  })

  it('o texto enfileirado troca os tokens dos anexos pelos caminhos', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ path: '/ups/001-a.png', name: '001-a.png' }), { status: 201, headers: { 'Content-Type': 'application/json' } }))
    abrir('c1')
    fireEvent.paste(campo(), { clipboardData: { files: [new File(['x'], 'a.png', { type: 'image/png' })] } })
    await waitFor(() => expect(campo().value).toContain('[📎 001-a.png]'))
    digitar(`olhe ${campo().value}`)
    altEnter()
    expect(enfileirar).toHaveBeenCalledWith(1, 'claude', 'olhe /ups/001-a.png', 'alt-enter')
  })

  it('!comando nunca vai para a fila: roda como comando de terminal', () => {
    abrir('k1')
    digitar('!ls')
    altEnter()
    expect(enfileirar).not.toHaveBeenCalled()
    expect(enviadas).toEqual([{ type: 'shell', localId: 'k1', command: 'ls' }])
  })

  it('pergunta pendente no Claude trabalhando: o Enter orienta o agente na hora, sem fila', () => {
    useStore.setState({ sessions: { c1: { ...sess('c1', 'claude'), pendingQuestion: { toolUseId: 'q1', questions: [] } } } })
    abrir('c1')
    digitar('use a opção b')
    enter()
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: 'use a opção b' }])
    expect(enfileirar).not.toHaveBeenCalled()
  })

  it('licença pendente no Claude trabalhando: o Enter manda na hora, sem fila', () => {
    useStore.setState({ sessions: { c1: { ...sess('c1', 'claude'), pendingPermissions: [{ requestId: 'r1' } as never] } } })
    abrir('c1')
    digitar('pode rodar')
    enter()
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: 'pode rodar' }])
    expect(enfileirar).not.toHaveBeenCalled()
  })

  it('/goal com o Claude trabalhando vale na hora: o Enter não o põe na fila', () => {
    abrir('c1')
    digitar('/goal pause')
    enter()
    expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: '/goal pause' }])
    expect(enfileirar).not.toHaveBeenCalled()
  })

  it('fila pausada no Claude trabalhando: o campo avisa que o Enter espera e a combinação entra no turno', () => {
    useStore.setState({ queues: { '1:claude': fila('claude', { paused: true, pauseReason: 'manual', items: [{ id: 3, text: 'a', createdAt: 'x', via: 'alt-enter' }] }) } })
    abrir('c1')
    expect(campo().placeholder).toBe('fila pausada — o Enter espera na fila (Retomar fila, acima) · Ctrl+Enter entra no turno atual')
    const { keybindings } = useStore.getState()
    cleanup()
    useStore.setState({ keybindings: { ...keybindings, resolved: { ...keybindings.resolved, 'chat.send': null } } })
    try {
      abrir('c1')
      expect(campo().placeholder).toMatch(/^fila pausada/)
      expect(campo().placeholder).not.toContain('turno atual')
    } finally { useStore.setState({ keybindings }) }
  })

  it('fila pausada no Kimi: Enter entra na fila e o campo avisa fila pausada', () => {
    useStore.setState({ queues: { '1:kimi': fila('kimi', { paused: true, pauseReason: 'error', items: [{ id: 3, text: 'a', createdAt: 'x', via: 'alt-enter' }] }) } })
    abrir('k1')
    expect(campo().placeholder).toMatch(/fila pausada/)
    digitar('mais um')
    enter()
    expect(enfileirar).toHaveBeenCalledWith(1, 'kimi', 'mais um', 'enter-busy')
    expect(enviadas).toEqual([])
    expect(campo().placeholder).toMatch(/fila pausada/)
  })

  it('a fila recusou (cheia): o texto volta ao campo e o erro aparece', async () => {
    enfileirar.mockRejectedValue(new Error('A fila já tem 20 mensagens.'))
    abrir('c1')
    digitar('vigésima primeira')
    altEnter()
    fireEvent.click(await screen.findByText('Pôr no campo'))
    expect(campo().value).toBe('vigésima primeira')
    expect(screen.getByText(/A fila já tem 20 mensagens/)).toBeTruthy()
  })

  it('a resposta do addToQueue que chega depois do WebSocket não sobrescreve a fila', async () => {
    let responde!: (q: OperatorQueue) => void
    enfileirar.mockReturnValue(new Promise<OperatorQueue>((r) => { responde = r }))
    abrir('c1')
    digitar('um')
    altEnter()
    // Outra aba enfileirou logo depois: o WebSocket já traz os dois.
    const dois = fila('claude', { items: [{ id: 7, text: 'um', createdAt: 'x', via: 'alt-enter' }, { id: 8, text: 'dois', createdAt: 'x', via: 'alt-enter' }] })
    useStore.getState().applyWsMessage({ type: 'operator_queue', projectId: 1, engine: 'claude', queue: dois })
    responde(fila('claude', { items: [{ id: 7, text: 'um', createdAt: 'x', via: 'alt-enter' }] }))
    await new Promise((r) => setTimeout(r, 0))
    expect(useStore.getState().queues['1:claude'].items.map((i) => i.id)).toEqual([7, 8])
  })
})

describe('Enter enquanto dita, com o agente trabalhando', () => {
  const transcribeAudio = vi.fn<MicDeps['transcribeAudio']>()
  const mic = () => screen.getByRole('button', { name: /Gravar áudio|Parar gravação|transcrevendo/ })
  const gravar = async () => {
    fireEvent.click(mic())
    await waitFor(() => expect(mic().textContent).toContain('⏺'))
  }
  beforeEach(() => { transcribeAudio.mockReset(); transcribeAudio.mockResolvedValue({ text: 'ditado final' }) })

  it('o Enter espera o microfone e vai para a fila', async () => {
    abrir('c1', { startMicCapture, transcribeAudio })
    await gravar()
    enter()
    await waitFor(() => expect(enfileirar).toHaveBeenCalledWith(1, 'claude', 'ditado final', 'enter-busy', true))
    expect(enviadas).toEqual([])
  })

  it('guarda e restaura o ditado até mesmo na recusa da fila', async () => {
    abrir('c1', { startMicCapture, transcribeAudio })
    await gravar()
    fireEvent.click(mic())
    await waitFor(() => expect(campo().value).toBe('ditado final'))
    const stash = () => fireEvent.keyDown(campo(), {key:'s', code:'KeyS', ctrlKey:true})
    stash()
    expect(campo().value).toBe('')
    stash()
    expect(campo().value).toBe('ditado final')
    enfileirar.mockRejectedValueOnce(new Error('cheia'))
    altEnter()
    await screen.findByText(/cheia/)
    fireEvent.click(recover())
    expect(campo().value).toBe('ditado final')
    ctrlEnter()
    expect(enviadas[0]).toMatchObject({text:'ditado final',dictated:true})
  })

  it('o Ctrl+Enter espera o microfone e entra no turno', async () => {
    abrir('c1', { startMicCapture, transcribeAudio })
    await gravar()
    ctrlEnter()
    await waitFor(() => expect(enviadas).toEqual([{ type: 'send_message', localId: 'c1', text: 'ditado final', dictated: true }]))
    expect(enfileirar).not.toHaveBeenCalled()
  })
})

it('recusa permite recuperar o anexo junto com o rascunho novo e a fila recebe a aba certa', async()=>{
  vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify({path:'/ups/001-a.png',name:'001-a.png'}),{status:201,headers:{'Content-Type':'application/json'}}))
  const sendText=vi.fn()
  useStore.setState({sessions:{c1:{...sess('c1','claude','idle'),extraTab:true,tabId:'extra'}},activeLocalId:'c1'})
  render(<WsContext.Provider value={{send:vi.fn(),sendText}}><ChatInput localId="c1" disabled={false}/></WsContext.Provider>)
  fireEvent.paste(campo(),{clipboardData:{files:[new File(['a'],'a.png',{type:'image/png'})]}})
  await waitFor(()=>expect(campo().value).toContain('001-a.png'))
  enter()
  digitar('outra')
  act(()=>sendText.mock.calls[0][1]('unsent'))
  expect(campo().value).toBe('outra')
  fireEvent.click(screen.getByText('Pôr no campo'))
  await waitFor(()=>expect(campo().value).toContain('001-a.png'))
  expect(campo().value).toContain('outra')
  altEnter()
  expect(enfileirar).toHaveBeenCalledWith(1,'claude',expect.stringContaining('/ups/001-a.png'),'alt-enter',undefined,'extra')
})

const mountSender = (sendText=vi.fn(),localId='c1') => ({
  sendText, ...render(<WsContext.Provider value={{send:vi.fn(),sendText}}><ChatInput localId={localId} disabled={false}/></WsContext.Provider>),
})
const recover = () => screen.getByRole('button',{name:'Pôr no campo'}) as HTMLButtonElement

it.each(['!echo oi','/compact agora'])('não mistura %s com uma mensagem no campo',async cmd=>{
  const {sendText}=mountSender()
  digitar(cmd);ctrlEnter()
  digitar('explique o erro acima')
  await act(async()=>sendText.mock.calls[0][1]('uncertain'))
  expect(campo().value).toBe('explique o erro acima')
  expect(recover().disabled).toBe(true)
  expect(screen.getByText(/Entrega incerta/)).toBeTruthy()
  expect(useStore.getState().chat.c1?.some(x=>x.kind==='command_output')).toBeFalsy()
  ctrlEnter()
  expect(sendText.mock.calls[1][0]).toMatchObject({type:'send_message',text:'explique o erro acima'})
  fireEvent.click(recover())
  expect(campo().value).toBe(cmd)
  expect(document.activeElement).toBe(campo())
})

it('lê e grava as chaves da versão instalada mesmo com chave de conta anterior',()=>{
  const {me,setAuth}=useStore.getState()
  setAuth('login',null)
  localStorage.setItem('claudinei:drafts:1','{"c1":"velho"}')
  localStorage.setItem('claudinei:drafts','{"c1":"mais novo"}')
  localStorage.setItem('claudinei.refChips','{"c1":[{"id":"a","text":"citação"}]}')
  setAuth('ready',me)
  abrir('c1')
  expect(campo().value).toBe('mais novo')
  expect(useRefChips.getState().chips.c1[0].text).toBe('citação')
  digitar('editado')
  expect(JSON.parse(localStorage.getItem('claudinei:drafts')!).c1).toBe('editado')
})

it.each(['login','locked','troca'] as const)('devolução sobrevive a %s e só aparece para quem enviou',async mode=>{
  const me=useStore.getState().me!
  const auth=useStore.getState().setAuth
  const old=mountSender()
  digitar('privado');ctrlEnter()
  old.unmount()
  if(mode==='troca') auth('ready',{...me,id:2})
  else auth(mode,null)
  old.sendText.mock.calls[0][1]('unsent')
  expect(Object.values(localStorage).join()).toContain('privado')
  auth('ready',{...me,id:2})
  const other=abrir('c1')
  expect(campo().value).toBe('')
  expect(screen.queryByText('privado')).toBeNull()
  other.unmount()
  auth('ready',me)
  abrir('c1')
  expect(campo().value).toBe('')
  expect(screen.getByText('privado')).toBeTruthy()
  fireEvent.click(screen.getByText('Descartar'))
  expect(screen.queryByText('privado')).toBeNull()
})

it('expira em outra tela sem tocar no rascunho e conserva a ordem do envio',async()=>{
  const old=mountSender()
  digitar('primeira');ctrlEnter()
  digitar('segunda');ctrlEnter()
  await act(async()=>old.sendText.mock.calls[1][1]('unsent'))
  digitar('digitando')
  old.unmount()
  const other=abrir('k1')
  await act(async()=>old.sendText.mock.calls[0][1]('unsent'))
  expect(screen.queryByText('primeira')).toBeNull()
  other.unmount()
  abrir('c1')
  expect(campo().value).toBe('digitando')
  expect(screen.getAllByText(/^(primeira|segunda)$/).map(x=>x.textContent)).toEqual(['primeira','segunda'])
  expect(useStore.getState().chat.c1.filter(i=>i.kind==='user_text')).toEqual([])
  digitar('!echo')
  expect(screen.getAllByText('Pôr no campo').every(b=>(b as HTMLButtonElement).disabled)).toBe(true)
})

it('recupera anexo, ditado e etiqueta só a pedido após 401 e remontagem',async()=>{
  vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify({path:'/ups/001-a.png',name:'001-a.png'}),{status:201,headers:{'Content-Type':'application/json'}}))
  const {me,setAuth}=useStore.getState()
  useStore.setState({historyLoadedFor:{c1:'c'}})
  useRefChips.getState().add('c1','trecho')
  localStorage.setItem('claudinei:drafts',JSON.stringify({c1:{text:'voz',spoken:[[0,3]]}}))
  const old=mountSender()
  campo().setSelectionRange(3,3)
  fireEvent.paste(campo(),{clipboardData:{files:[new File(['a'],'a.png',{type:'image/png'})]}})
  await waitFor(()=>expect(campo().value).toContain('001-a.png'))
  ctrlEnter()
  old.unmount()
  setAuth('login',null)
  old.sendText.mock.calls[0][1]('uncertain')
  setAuth('ready',me)
  abrir('c1')
  expect(useStore.getState().historyLoadedFor.c1).toBeUndefined()
  expect(useRefChips.getState().chips.c1).toBeUndefined()
  digitar('novo')
  fireEvent.click(recover())
  expect(campo().value).toMatch(/voz.*\/ups\/001-a.png.*novo/s)
  expect(useRefChips.getState().chips.c1[0].text).toBe('trecho')
  expect(JSON.parse(localStorage.getItem('claudinei:drafts')!).c1.spoken).toEqual([[0,3]])
})

it('avisa se o item só ficou na memória',()=>{
  const {sendText}=mountSender()
  digitar('sem espaço');ctrlEnter()
  vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw Error('quota')})
  act(()=>sendText.mock.calls[0][1]('unsent'))
  expect(screen.getByText(/janela aberta/)).toBeTruthy()
  fireEvent.click(recover())
  expect(campo().value).toBe('sem espaço')
})

it.each([' !important não funciona, veja ', '!echo oi '])('recupera espaços e caminho do anexo sem mudar o tipo de %s',async text=>{
  vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({path:'/ups/001-a.png',name:'001-a.png'}))
  const {sendText}=mountSender()
  digitar(text)
  campo().setSelectionRange(text.length,text.length)
  fireEvent.paste(campo(),{clipboardData:{files:[new File(['a'],'a.png',{type:'image/png'})]}})
  await waitFor(()=>expect(campo().value).toContain('001-a.png'))
  ctrlEnter()
  act(()=>sendText.mock.calls[0][1]('unsent'))
  fireEvent.click(recover())
  expect(campo().value).toBe(text+'/ups/001-a.png')
  ctrlEnter()
  expect(sendText.mock.calls[1][0]).toEqual(sendText.mock.calls[0][0])
})

it('guarda antes de limpar o campo, oculta pendência viva e apaga no recibo',()=>{
  const {sendText}=mountSender()
  digitar('pendência');ctrlEnter()
  const saved=()=>Object.keys(localStorage).filter(k=>k.startsWith('claudinei:returned:')).map(k=>JSON.parse(localStorage.getItem(k)!))
  expect(saved()).toMatchObject([{draft:{text:'pendência'},reason:'unsent',pending:expect.any(String)}])
  const delivery=sendText.mock.calls[0][1]
  delivery.transmitted()
  expect(saved()[0].reason).toBe('uncertain')
  act(()=>window.dispatchEvent(new StorageEvent('storage')))
  expect(screen.queryByText('pendência')).toBeNull()
  delivery.accepted()
  expect(saved()).toEqual([])
})

it('pôr no campo encerra navegação por setas',()=>{
  const {sendText}=mountSender()
  useStore.getState().addLocalUserText('c1','antes')
  digitar('recupere');ctrlEnter()
  act(()=>sendText.mock.calls[0][1]('unsent'))
  const up=()=>fireEvent.keyDown(campo(),{key:'ArrowUp'})
  up()
  expect(campo().value).toBe('antes')
  fireEvent.click(recover())
  up()
  expect(campo().value).toBe('recupere\nantes')
})

it('recusa HTTP permanece na lista após desmontar sem misturar o comando',async()=>{
  let reject!:(e:Error)=>void
  enfileirar.mockReturnValueOnce(new Promise((_,r)=>{reject=r}))
  const old=abrir('c1')
  digitar('/compact agora');enter()
  digitar('novo')
  old.unmount()
  await act(async()=>reject(Error('fila recusada')))
  abrir('c1')
  expect(campo().value).toBe('novo')
  expect(recover().disabled).toBe(true)
  digitar('   ')
  expect(recover().disabled).toBe(false)
  fireEvent.click(recover())
  expect(campo().value).toBe('/compact agora')
})

it('upload em andamento impede recuperação com explicação',async()=>{
  let resolve!:(res:Response)=>void
  vi.spyOn(globalThis,'fetch').mockReturnValueOnce(new Promise(r=>{resolve=r}))
  const {sendText}=mountSender()
  digitar('aguarde');ctrlEnter()
  act(()=>sendText.mock.calls[0][1]('unsent'))
  fireEvent.paste(campo(),{clipboardData:{files:[new File(['a'],'a.png',{type:'image/png'})]}})
  expect(recover().disabled).toBe(true)
  expect(screen.getByText(/Aguarde o envio do anexo/)).toBeTruthy()
  await act(async()=>resolve(Response.json({name:'a.png',path:'/a.png'})))
  expect(recover().disabled).toBe(false)
})

it('releitura por storage ignora item corrompido, mantém memória e não descarta se removeItem falhar',()=>{
  const {sendText}=mountSender()
  digitar('incerto');ctrlEnter()
  act(()=>sendText.mock.calls[0][1]('uncertain'))
  expect(useStore.getState().chat.c1.some(i=>i.kind==='user_text' && i.text==='incerto')).toBe(true)
  const key=Object.keys(localStorage).find(k=>k.startsWith('claudinei:returned:'))!
  const row=JSON.parse(localStorage.getItem(key)!)
  localStorage.setItem('claudinei:returned:bad','{')
  localStorage.setItem('claudinei:returned:other',JSON.stringify({...row,id:'other',draft:{text:'janela B'}}))
  const fail=vi.spyOn(Storage.prototype,'removeItem').mockImplementation(()=>{throw Error()})
  fireEvent.click(screen.getByText('Descartar'))
  expect(screen.getByText(/Não foi possível remover/)).toBeTruthy()
  expect(screen.getByText('incerto')).toBeTruthy()
  fail.mockRestore()
  digitar('volátil');ctrlEnter()
  vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw Error('quota')})
  act(()=>sendText.mock.calls[1][1]('unsent'))
  act(()=>window.dispatchEvent(new StorageEvent('storage',{key:'claudinei:returned:other'})))
  expect(screen.getByText('janela B')).toBeTruthy()
  expect(screen.getByText('volátil')).toBeTruthy()
  for(const button of screen.getAllByText('Descartar')) fireEvent.click(button)
})

it('O1 queda sem resposta HTTP na fila devolve como incerto',async()=>{
  enfileirar.mockRejectedValueOnce(new TypeError('conexão encerrada'))
  abrir('c1');digitar('possivelmente recebida');altEnter()
  await screen.findByText('Pôr no campo')
  const saved=()=>Object.keys(localStorage).filter(k=>k.startsWith('claudinei:returned:')).map(k=>JSON.parse(localStorage.getItem(k)!))
  expect(saved().find((r:any)=>r.draft.text==='possivelmente recebida')?.reason).toBe('uncertain')
})
it.each(['idle','working'] as const)('Kimi %s mantém o texto acima do limite no campo sem confirmar',status=>{
  useStore.setState({sessions:{k1:sess('k1','kimi',status)},activeLocalId:'k1'})
  abrir('k1')
  const text=status==='working'?'á'.repeat(60001):'\x01'.repeat(880000)
  digitar(text)
  enter()
  expect(campo().value.length).toBe(text.length)
  expect(enfileirar).not.toHaveBeenCalled()
  expect(enviadas).toHaveLength(0)
})
