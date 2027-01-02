import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { render, cleanup, fireEvent, act, waitFor, screen } from '@testing-library/react'
import { useState } from 'react'
import { ChatInput } from '../components/ChatInput'
import { SideColumn } from '../components/SideColumn'
import { RaceInteraction } from '../components/RaceInteraction'
import { RemoteComposer } from '../components/RemoteComposer'
import { useSideStore } from '../branch/sideStore'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import type { Draft } from '../speech/dictation'
import { startMicCapture } from '../speech/recorder'
import { transcribeAudio } from '../api'

vi.mock('../speech/recorder', () => ({
  micSupported: () => true,
  startMicCapture: vi.fn(async () => ({ stop: () => new Float32Array(1000).fill(0.1) })),
}))
vi.mock('../api', async real => ({ ...await real<typeof import('../api')>(), transcribeAudio: vi.fn() }))

const tx = vi.mocked(transcribeAudio)
const send = vi.fn()
let userId = 100
const session = { projectId: 1, localId: 'a', status: 'idle' as const, tabId: 't1', generation: 'g1',
  engineSessionId: 'conversation', updatedAt: '', engine: 'claude' }
const mount = () => render(<WsContext.Provider value={{ send }}>
  <ChatInput key="a" localId="a" disabled={false} />
</WsContext.Provider>)
function deferred() {
  let resolve!: (value: { text: string }) => void
  const promise = new Promise<{ text: string }>(done => { resolve = done })
  return { resolve, promise }
}
const field = () => document.querySelector('textarea')!
async function start() {
  fireEvent.click(screen.getByLabelText('Gravar áudio'))
  await screen.findByLabelText('Parar gravação')
}
async function record() {
  await start()
  fireEvent.click(screen.getByLabelText('Parar gravação'))
  await waitFor(() => expect(tx).toHaveBeenCalled())
}
let network = false
beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  userId++
  useStore.setState({ chat: {}, activeLocalId: 'a', sessions: { a: session }, me: { id: userId, setupRequired: false } })
  tx.mockResolvedValue({ text: 'api' })
  network = false
  vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    if (!String(url).endsWith('/vocabulary')) return Response.json({})
    if (network) throw Error('offline')
    const projectId = Number(String(url).match(/projects\/(\d+)/)?.[1]) || null
    const entry = { mode: 'apply', enabled: true, scope: projectId ? 'project' : 'personal' }
    return Response.json({ userId, projectId, revision: 1, entries: [
      { ...entry, heard: 'api', preferred: projectId === 2 ? 'outro projeto' : projectId ? 'API-' + userId : 'pessoal' },
      { ...entry, heard: 'sigla', preferred: 'api' },
    ] })
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('prévia crua, final uma vez, seleção no meio, desfazer por ocorrência e tudo sem perder a marca', async () => {
  mount()
  fireEvent.change(field(), { target: { value: '🌙abc fim' } })
  field().setSelectionRange(2, 5)
  await start()
  await act(async () => { await vi.mocked(startMicCapture).mock.calls[0][0](new Float32Array(500).fill(.1)) })
  expect(field().value).toBe('🌙 api fim')
  expect(field().selectionStart).toBe(6)
  expect(JSON.stringify(localStorage)).not.toContain('🌙 api')
  tx.mockResolvedValueOnce({ text: 'api sigla api' })
  fireEvent.click(screen.getByLabelText('Parar gravação'))
  await waitFor(() => expect(field().value).toBe(`🌙 API-${userId} api API-${userId} fim`))
  expect(field().selectionStart).toBe(field().value.indexOf(' fim'))
  fireEvent.click(screen.getAllByRole('button', { name: /Desfazer API-/ })[1])
  expect(field().value).toBe(`🌙 API-${userId} api api fim`)
  fireEvent.click(screen.getByText('Desfazer tudo'))
  expect(field().value).toBe('🌙 api sigla api fim')
  fireEvent.keyDown(field(), { key: 'Enter' })
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ dictated: true, text: '🌙 api sigla api fim' }))
  expect(screen.queryByText('Desfazer tudo')).toBeNull()
})

it('isola dois usuários e preserva a edição manual entre gravações seguidas', async () => {
  const first = mount()
  await record()
  await waitFor(() => expect(field().value).toBe('API-' + userId))
  await record()
  await waitFor(() => expect(field().value).toBe(`API-${userId} API-${userId}`))
  fireEvent.change(field(), { target: { value: 'minha API-' + userId } })
  fireEvent.click(screen.getByText('Desfazer tudo'))
  expect(field().value).toBe('minha api')
  first.unmount()
  localStorage.clear()
  useStore.setState({ me: { id: ++userId, setupRequired: false } })
  mount()
  await record()
  await waitFor(() => expect(field().value).toBe('API-' + userId))
})

it('protege argumento digitado e usa o texto cru com aviso na falha de rede', async () => {
  mount()
  fireEvent.change(field(), { target: { value: '!echo ' } })
  await record()
  await waitFor(() => expect(field().value).toBe('!echo api'))
  fireEvent.change(field(), { target: { value: 'teste' } })
  network = true
  await record()
  await waitFor(() => expect(field().value).toBe('teste api'))
  expect(screen.getByText(/dicionário indisponível/i)).toBeTruthy()
})

it('uma alteração durante a transcrição cancela o envio pendente e oferece o texto no cursor atual', async () => {
  const result = deferred()
  tx.mockReturnValueOnce(result.promise)
  mount()
  await start()
  fireEvent.keyDown(field(), { key: 'Enter' })
  fireEvent.change(field(), { target: { value: 'manual' } })
  await act(async () => result.resolve({ text: 'api' }))
  expect(field().value).toBe('manual')
  expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'send_message' }))
  fireEvent.click(await screen.findByText('Inserir no cursor'))
  await waitFor(() => expect(field().value).toBe('manual api'))
})

it('oferece na origem após desmontar e voltar ao projeto e conta, mesmo com outros metadados', async () => {
  const result = deferred()
  tx.mockReturnValueOnce(result.promise)
  const first = mount()
  await record()
  first.unmount()
  const sessionAs = (patch: Partial<typeof session>, id = userId) => useStore.setState({
    sessions: { a: { ...session, ...patch } }, me: { id, setupRequired: false },
  })
  sessionAs({ projectId: 2 })
  mount()
  await act(async () => result.resolve({ text: 'só na origem' }))
  for (const patch of [{ projectId: 2 }, {}]) {
    act(() => sessionAs(patch, Object.keys(patch).length ? userId : userId + 1))
    expect(document.body.textContent).not.toContain('só na origem')
    expect(field().value).toBe('')
  }
  act(() => sessionAs({ tabId: 't2', generation: 'g2', engineSessionId: 'outra' }))
  expect(await screen.findByText('só na origem')).toBeTruthy()
  fireEvent.click(screen.getByText('Inserir no cursor'))
  expect(field().value).toBe('só na origem')
})

it.each(['lateral', 'race'])('aplica no projeto na %s', async name => {
  if (name === 'lateral') {
    useSideStore.setState({ sides: { '1:claude': { info: { id: 'side', status: 'idle', files: 'read_only' }, items: [] } as any } })
    render(<SideColumn projectId={1} engine="claude" localId="a"/>)
  } else {
    render(<RaceInteraction lane={{ status: 'done' } as any} label="A" url="/a" busy={false} projectId={1}
      canSend action={vi.fn()} micLocked={false} recording={vi.fn()}/>)
  }
  await record()
  await waitFor(() => expect(field().value).toBe('API-' + userId))
  fireEvent.click(screen.getByText('Desfazer tudo'))
  expect(field().value).toBe('api')
})

it('celular passa o prefixo exato e desfaz só as mudanças devolvidas pelo servidor', async () => {
  const request = vi.fn(async (body: any) => body.action === 'voiceResult' ?
    { text: 'API', changes: [{ start: 3, end: 6, original: 'api', preferred: 'API', scope: 'project' as const }] } : {})
  function Phone() {
    const [draft, change] = useState<Draft>({ text: '🌙 fim' })
    return <RemoteComposer {...{ draft, change, send, request }} disabled={false} speech />
  }
  render(<Phone/>)
  field().setSelectionRange(2, 2)
  await start()
  fireEvent.click(screen.getByLabelText('Parar gravação'))
  await waitFor(() => expect(field().value).toBe('🌙 API fim'))
  expect(request.mock.calls.at(-1)?.[0]).toMatchObject({ before: '🌙 ' })
  fireEvent.click(screen.getByText('Desfazer tudo'))
  expect(field().value).toBe('🌙 api fim')
  expect(fetch).not.toHaveBeenCalled()
})

it('ao sair durante a gravação, fecha a captura e oferece o áudio transcrito ao voltar', async () => {
  tx.mockResolvedValue({ text: 'a última frase' })
  const first = mount()
  await start()
  first.unmount()
  mount()
  expect(await screen.findByText('a última frase')).toBeTruthy()
  expect(field().value).toBe('')
  expect(tx).toHaveBeenCalledTimes(1)
})

it('uma reconexão da mesma conversa não invalida a seleção nem duplica a fala', async () => {
  const result = deferred()
  tx.mockReturnValueOnce(result.promise)
  const view = render(<ChatInput localId="a" disabled={false} />)
  await record()
  view.rerender(<ChatInput localId="a" disabled />)
  act(() => useStore.setState({ sessions: { a: { ...session, updatedAt: 'voltou' } } }))
  view.rerender(<ChatInput localId="a" disabled={false} />)
  await act(async () => result.resolve({ text: 'api' }))
  expect(field().value).toBe('API-' + userId)
  expect(screen.queryByText('Inserir no cursor')).toBeNull()
})

it('falha da transcrição cancela o envio, descarta a prévia e conserva a seleção original', async () => {
  mount()
  fireEvent.change(field(), { target: { value: 'manual' } })
  field().setSelectionRange(2, 4)
  await start()
  await act(async () => { await vi.mocked(startMicCapture).mock.calls[0][0](new Float32Array(500).fill(.1)) })
  tx.mockRejectedValueOnce(Error('offline'))
  fireEvent.keyDown(field(), { key: 'Enter' })
  await screen.findByLabelText('Gravar áudio')
  expect(field().value).toBe('manual')
  expect([field().selectionStart, field().selectionEnd]).toEqual([2, 4])
  expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'send_message' }))
})

it.each([
  ['primeiro id do Codex', { engine: 'codex', engineSessionId: null }, { engineSessionId: 'id' }],
  ['primeira mensagem do Claude', { engineSessionId: null, status: 'working' }, { engineSessionId: 'id' }],
  ['reinício', {}, { generation: 'g2' }],
  ['retomada', { status: 'stopped' }, { status: 'idle', generation: 'g2', engineSessionId: 'nova' }],
  ['primeira aba', { tabId: undefined }, { tabId: 't2' }],
  ['/clear', {}, { engineSessionId: 'outra' }],
] as const)('entrega após %s no mesmo campo', async (_, from, to) => {
  const set = (patch: object) => useStore.setState({ sessions: { a: { ...session, ...patch } } })
  set(from)
  const result = deferred()
  tx.mockReturnValueOnce(result.promise)
  mount()
  fireEvent.change(field(), { target: { value: 'digitado ' } })
  await record()
  act(() => set({ ...from, ...to }))
  await act(async () => result.resolve({ text: 'minha fala longa' }))
  expect(field().value).toBe('digitado minha fala longa')
})

it('a prévia cede à digitação e não vai para o rascunho nem para o envio', async () => {
  mount()
  fireEvent.change(field(), { target: { value: 'antes fim' } })
  field().setSelectionRange(5, 5)
  await start()
  const tick = () => act(async () => { await vi.mocked(startMicCapture).mock.calls[0][0](new Float32Array(500).fill(.1)) })
  await tick()
  expect(field().value).toBe('antes api fim')
  fireEvent.input(field(), { target: { value: 'antes api digitado fim', selectionStart: 18 } })
  await tick()
  expect(field().value).toBe('antes digitado fim')
  fireEvent.keyDown(field(), { key: 'Enter' })
  await screen.findByText('Inserir no cursor')
  expect(JSON.stringify(localStorage)).not.toContain('antes api')
  expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'send_message' }))
})

it('usa o vocabulário específico do projeto selecionado', async () => {
  useStore.setState({ sessions: { a: { ...session, projectId: 2 } } })
  mount()
  await record()
  await waitFor(() => expect(field().value).toBe('outro projeto'))
})

it('substituir lateral preserva o que já estava escrito', () => {
  const side = (id: string) => useSideStore.setState({ sides: { '1:claude': { info: { id, status: 'idle', files: 'read_only' }, items: [] } as any } })
  side('antes')
  render(<SideColumn projectId={1} engine="claude" localId="a"/>)
  fireEvent.change(field(), { target: { value: 'manual' } })
  act(() => side('depois'))
  expect(field().value).toBe('manual')
})

it('celular mantém a fala e avisa o excesso sem mandar prefixo grande', async () => {
  const request = vi.fn(async (body: any) => {
    if (body.before?.length > 8001) throw Error('400')
    return body.action === 'voiceResult' ? { text: 'mais' } : {}
  })
  function Phone() {
    const [draft, change] = useState<Draft>({ text: 'a'.repeat(8100) })
    return <RemoteComposer {...{ draft, change, send, request }} disabled={false} speech />
  }
  render(<Phone/>)
  field().setSelectionRange(8100, 8100)
  await start()
  fireEvent.click(screen.getByLabelText('Parar gravação'))
  await waitFor(() => expect(field().value.slice(-5)).toBe(' mais'))
  expect(screen.getByText('8105 / 8000')).toBeTruthy()
})

it('uma falha depois de desmontar fica visível na origem', async () => {
  tx.mockRejectedValueOnce(Error('offline'))
  const first = mount()
  await start()
  first.unmount()
  mount()
  expect(await screen.findByRole('alert')).toBeTruthy()
})

it('um espaço digitado ao lado de outro mantém o cursor entre os dois ao retirar a prévia', async () => {
  mount()
  fireEvent.change(field(), { target: { value: 'antes fim' } })
  field().setSelectionRange(5, 5)
  await start()
  await act(async () => { await vi.mocked(startMicCapture).mock.calls[0][0](new Float32Array(500).fill(.1)) })
  expect(field().value).toBe('antes api fim')
  fireEvent.input(field(), { target: { value: 'antes api  fim', selectionStart: 10 } })
  expect(field().value).toBe('antes  fim')
  expect(field().selectionStart).toBe(6)
})

it('O1 soma a marca de ditado antes de liberar o envio no celular',async()=>{
  const {withDictation}=await import('../../../shared/speech')
  const text='a'.repeat(7995)
  const props={speech:true,send,change:vi.fn(),disabled:false,request:vi.fn()}
  const v=render(<RemoteComposer {...props} draft={{text,spoken:[[0,text.length]]}}/>)
  expect(screen.getByRole('alert').textContent).toBe(withDictation(text,true).length+' / 8000')
  expect(document.querySelector<HTMLButtonElement>('.rc-primary')?.disabled).toBe(true)
  fireEvent.submit(document.querySelector('form')!)
  expect(send).not.toHaveBeenCalled()
  v.rerender(<RemoteComposer {...props} draft={{text}}/>)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(document.querySelector<HTMLButtonElement>('.rc-primary')?.disabled).toBe(false)
})

import {wrapEvidence,evidence} from '../browser/Evidence'
import {readDraft,saveDraft} from '../drafts'
it.each(['','antes'])('dita antes do cartão preservando o prefixo %j e a marca de voz',async prefix=>{
  const card=wrapEvidence('captura')
  saveDraft('a',evidence(card).join(prefix))
  mount()
  field().setSelectionRange(prefix.length,prefix.length)
  await record()
  const value=(prefix?prefix+' ':'')+'API-'+userId
  await waitFor(()=>expect(field().value).toBe(value))
  expect(evidence(readDraft('a'))).toMatchObject({plain:value,cards:[card]})
  fireEvent.keyDown(field(),{key:'Enter'})
  expect(send).toHaveBeenCalledWith(expect.objectContaining({dictated:true,text:evidence(card).join(value)}))
})
