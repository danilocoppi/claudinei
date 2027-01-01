import { chatFollow } from '../chat/listHandle'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderComJanela as render } from './viewport'
import { ChatView } from '../components/ChatView'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import { closeVisit, extendVisit, useVisit, visitHit } from '../chat/historyVisit'
import { useRefChips } from '../chat/refChips'
import { gotoHit, gotoMessage } from '../chat/findRun'
import { visitKey, visitModel, type VisitPage } from '../chat/visitModel'
import { editTargetOf } from '../components/undo/EditFromHereDialog'
import { historyEvents } from '../../../shared/test/history-events'
import type { ChatItem, EngineMeta, SearchHit, SessionInfo } from '../types'

const session: SessionInfo = { localId: 's', projectId: 1, status: 'idle', engine: 'claude', engineSessionId: 'c', updatedAt: 'x' }
const engine: EngineMeta = { id: 'claude', label: 'Claude Code', icon: 'claude', models: [''], efforts: ['auto'],
  permissions: ['default'], slashSource: 'protocol', slashCommands: [] }
const event = (pos: number, text = 'continue') =>
  ({ pos, kind: 'user' as const, raw: {}, message: { role: 'user', content: text } })
const hit = (pos: number): SearchHit => ({ pos, field: 'text', snippet: 'continue', generation: 'g', eventIndex: 0, blockIndex: 0 })
const page = (pos: number): VisitPage => ({ status: 'ok', generation: 'g', engineSessionId: 'c', direct: true,
  unit: 'byte', previous: pos || null, next: pos + 10, events: [event(pos)] })
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } })
const current = () => useVisit.getState().visit
const calls = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/history/window'))
const send = vi.fn()
function mount() {
  render(<WsContext.Provider value={{ send } as never}><ChatView /></WsContext.Provider>)
}
function fake(fn: (q: URLSearchParams) => Response | Promise<Response>) {
  vi.mocked(fetch).mockImplementation(async url => {
    if (String(url).includes('/history/window')) return fn(new URL(String(url), 'http://test').searchParams)
    if (String(url).includes('/history?')) return json({ events: [], before: 0, atStart: true })
    return json([])
  })
}
beforeEach(() => {
  localStorage.clear()
  send.mockClear()
  const items: ChatItem[] = [{ key: 'p300', kind: 'user_text', text: 'continue' }]
  useStore.setState({
    projects: [{ id: 1, name: 'P', path: '/synthetic', color: '#fff', icon: '📁' }],
    sessions: { s: session, other: { ...session, localId: 'other' } }, chat: { s: items }, streaming: {},
    historyLoadedFor: { s: 'c' }, historyCursor: { s: { before: 300, atStart: false, conv: 'c' } },
    view: 'chat', activeLocalId: 's', marks: {}, engines: [engine], find: null, folds: {}, orphanResults: {}, authStatus: 'ready',
  })
  vi.spyOn(globalThis, 'fetch')
  fake(q => json(page(Number(q.get('pos')))))
})
afterEach(() => { cleanup(); closeVisit(); window.getSelection()?.removeAllRanges(); vi.restoreAllMocks() })

describe('identidade e lacunas', () => {
  it('localiza cada bloco repetido e reúne a ferramenta só quando a chamada chega', () => {
    const events = historyEvents()
    const model = visitModel([{ ...page(0), events }])
    expect(visitKey(model, { ...hit(40), blockIndex: 1 })).toBe('p40.1')
    expect(visitKey(model, { ...hit(40), eventIndex: 1 })).toBe('p40.2')
    expect(visitKey(model, { pos: 40, field: 'text' })).toBe('ambiguous')
    const output = { ...hit(260), field: 'tool_output' as const, toolUseId: 't1' }
    const orphan = visitModel([{ ...page(0), events: events.slice(6) }])
    expect(visitKey(orphan, output)).toMatch(/^orphan-/)
    expect(orphan.rows[0]).toMatchObject({ kind: 'orphan', result: 'saída' })
    expect(visitKey(model, output)).toBe('p140')
    expect(model.rows.some(row => row.kind === 'orphan')).toBe(false)
  })

  it('junta pedaços parciais e mantém o grupo omitido no lugar', () => {
    const model = visitModel([{ ...page(0), omittedLines: [{ pos: 10, bytes: 20, partial: true }] },
      { ...page(80), omittedLines: [{ pos: 30, bytes: 40, partial: true }], omitted: { pos: 70, count: 3 } }])
    expect(model.rows.map(row => row.pos)).toEqual([0, 10, 70, 80])
    expect(model.rows[1]).toMatchObject({ kind: 'gap', bytes: 60 })
    expect(model.rows[2]).toMatchObject({ kind: 'gap', count: 3 })
  })

  it('mantém só três páginas ao avançar e voltar sem costurar o chat', async () => {
    fake(q => json(page(Number(q.get('pos')) - (q.get('direction') === 'before' ? 10 : 0))))
    const { chat, historyCursor } = useStore.getState()
    await visitHit('s', hit(30))
    for (let i = 0; i < 6; i++) await extendVisit('after')
    expect(current()?.pages.map(p => p.previous)).toEqual([70, 80, 90])
    for (let i = 0; i < 6; i++) await extendVisit('before')
    expect(current()?.pages.map(p => p.previous)).toEqual([10, 20, 30])
    expect(current()?.cache.length).toBe(0)
    expect(useStore.getState().chat).toBe(chat)
    expect(useStore.getState().historyCursor).toBe(historyCursor)
    for (const pos of [130, 160, 200]) await visitHit('s', hit(pos))
    expect(current()?.cache.length).toBe(2)
    const requests = calls().length
    await visitHit('s', hit(160))
    expect(calls()).toHaveLength(requests)
    expect(current()?.focus.key).toBe('p160')
  })
})

it.each(['session_status','sessions_snapshot'])('outra janela relança a mesma conversa via %s', async type => {
  const old = {...session,tabId:'A',generation:'g1'}
  useStore.setState({sessions:{s:old}, historyLoadedFor:{s:'c'}})
  fake(()=>json(page(10)))
  await visitHit('s',hit(10))
  expect(current()).toBeTruthy()
  useStore.getState().addLocalUserText('s','só aqui')
  useStore.setState({streaming:{s:'antigo'},unread:{s:true} as any})
  const shown = useStore.getState()
  const next = {...old,generation:'g2'}
  const ws = useStore.getState().applyWsMessage
  ws(type==='session_status'?{type,...next}:{type,sessions:[next]})
  expect(current()).toBeNull()
  expect(useStore.getState().sessions.s.generation).toBe('g2')
  expect(useStore.getState().historyLoadedFor.s).toBe('c')
  for (const key of ['chat','historyCursor','unread'] as const) expect(useStore.getState()[key].s).toBe(shown[key].s)
  expect(useStore.getState().streaming.s).toBeUndefined()
  const before = useStore.getState().chat.s
  ws({type:'session_event',localId:'s',generation:'g1',event:event(3)})
  expect(useStore.getState().chat.s).toBe(before)
})

it('descarta resposta atrasada mesmo se o transporte ignora o aborto e o terminal volta', async () => {
  let resolve!: (value: Response) => void
  fake(q => q.get('pos') === '10' ? new Promise(r => { resolve = r }) : json(page(100)))
  const old = visitHit('s', hit(10))
  useStore.setState({ activeLocalId: 'other' })
  useStore.setState({ activeLocalId: 's' })
  await visitHit('s', hit(100))
  expect(calls()[0][1]?.signal?.aborted).toBe(true)
  resolve(json(page(10)))
  await old
  expect(current()?.focus.key).toBe('p100')
  useStore.setState({ sessions: { s: { ...session, engineSessionId: 'new' } } })
  expect(current()).toBeNull()
  useStore.setState({ sessions: { s: session } })
  await visitHit('s', hit(20))
  useStore.getState().setAuth('login')
  expect(current()).toBeNull()
})

it('tenta uma pista única após stale e não escolhe entre candidatos ambíguos', async () => {
  fake(() => json({ status: 'stale' }))
  await visitHit('s', hit(20))
  expect(calls()).toHaveLength(2)
  expect(String(calls()[1][0])).not.toMatch(/generation|eventIndex|blockIndex/)
  expect(useVisit.getState().notice).toBe('changed')
  fake(() => json({ status: 'ambiguous' }))
  await visitHit('s', hit(20))
  expect(useVisit.getState().notice).toBe('ambiguous')
  expect(current()).toBeNull()
})

it.each(['no_reader', 'fork_pending', 'read_failed', 'offline'])('mantém a paginação anterior em %s', async reason => {
  vi.mocked(fetch).mockImplementation(async url => {
    if (!String(url).includes('/window')) return json({ events: [event(20)], before: 20, atStart: true })
    if (reason === 'offline') throw new TypeError('sem rede')
    return json({ status: 'unavailable', reason })
  })
  useStore.getState().openFind('s')
  useStore.getState().patchFind('s', '', { hits: [hit(20)] })
  await gotoHit(0)
  expect(useStore.getState().find?.currentKey).toBe('p20')
  expect(useVisit.getState()).toMatchObject({ visit: null, notice: null })
})

it('três “continue” iguais: visita no do meio não muda o alvo do lápis ao vivo', async () => {
  const live = useStore.getState().chat.s
  const before = editTargetOf(live, undefined, 0)
  fake(() => json({ ...page(200), events: [event(100), event(200), event(300)], previous: null, next: null }))
  mount()
  await waitFor(() => expect(document.querySelector('.msg-edit')).toBeTruthy())
  const field = document.querySelector<HTMLTextAreaElement>('.chat-compose__area')!
  field.focus()
  fireEvent.change(field, { target: { value: 'rascunho intacto' } })
  act(() => gotoMessage('s', 200))
  await waitFor(() => expect(document.activeElement?.getAttribute('data-message-key')).toBe('p200'))
  expect(document.querySelector('.history-visit .visit-target')?.textContent).toContain('continue')
  expect(document.querySelector('.msg-edit, .undo-line, .pcard-stack')).toBeNull()
  expect(editTargetOf(useStore.getState().chat.s, undefined, 0)).toEqual(before)
  expect(before.occurrence).toBe(0)
  expect(editTargetOf(current()!.model.items, undefined, 1).occurrence).toBe(1)
  act(() => useStore.getState().applyWsMessage({ type: 'session_event', localId: 's',
    event: { kind: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'chegou depois' }] }, raw: {} } }))
  await screen.findByText(/1 nova/)
  expect(document.querySelector('.history-visit')?.textContent).not.toContain('chegou depois')
  fireEvent.click(document.querySelector('.visit-return')!)
  await waitFor(() => expect(document.activeElement).toBe(field))
  expect(field.value).toBe('rascunho intacto')
  expect(document.querySelector('.msg-edit')).toBeTruthy()
  expect(editTargetOf(useStore.getState().chat.s, undefined, 0)).toEqual(before)
  expect(current()).toBeNull()
})

it('abre dobras isoladas, segue Enter e Shift+Enter sem rede e fecha barra antes da visita', async () => {
  fake(() => json({ ...page(20), events: [10, 20, 30].map(pos => ({
    kind: 'assistant', pos, message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'penso ' + pos }] }, raw: {},
  })) }))
  mount()
  act(() => {
    useStore.getState().openFind('s')
    useStore.getState().patchFind('s', '', { hits: [20, 10].map(pos => ({ ...hit(pos), field: 'thinking' })) })
  })
  await act(async () => { await gotoHit(0) })
  const focused = (key: string) => waitFor(() => expect(document.activeElement?.getAttribute('data-message-key')).toBe(key))
  await focused('p20')
  expect(document.querySelector('.history-visit .action-group--open')).toBeTruthy()
  expect(useStore.getState().folds).toEqual({})
  fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
  await focused('p10')
  fireEvent.keyDown(document.activeElement!, { key: 'Enter', shiftKey: true })
  await focused('p20')
  expect(calls()).toHaveLength(1)
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(useStore.getState().find).toBeNull()
  expect(current()).toBeTruthy()
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(current()).toBeNull()
})

it('avisa sobre o custo do OpenCode, não costura o chat e sai ao enviar', async () => {
  fake(() => json({ ...page(20), unit: 'index', direct: false, next: 300 }))
  mount()
  act(() => gotoMessage('s', 20))
  await screen.findByText(/OpenCode lê/)
  expect(screen.queryByText('Trazer seguintes')).toBeNull()
  const field = document.querySelector<HTMLTextAreaElement>('.chat-compose__area')!
  fireEvent.change(field, { target: { value: 'enviar agora' } })
  fireEvent.click(document.querySelector('.chat-send')!)
  expect(send).toHaveBeenCalledWith({ type: 'send_message', localId: 's', text: 'enviar agora' })
  expect(current()).toBeNull()
})

it('a ocorrência na lista ativa fecha a visita sem pedir histórico', async () => {
  useStore.getState().openFind('s')
  useStore.getState().patchFind('s', '', { hits: [hit(10), hit(300)] })
  await gotoHit(0)
  expect(current()).toBeTruthy()
  await gotoHit(1)
  expect(current()).toBeNull()
  expect(useStore.getState().find?.currentKey).toBe('p300')
  expect(calls()).toHaveLength(1)
})

it('não troca de alvo quando a resposta anterior chega depois de um salto em memória', async () => {
  await visitHit('s', hit(20))
  let finish!: (value: Response) => void
  fake(() => new Promise(r => { finish = r }))
  const pending = visitHit('s', hit(10))
  await visitHit('s', hit(20))
  finish(json(page(10)))
  await pending
  expect(current()?.focus.key).toBe('p20')
  expect(calls()[1][1]?.signal?.aborted).toBe(true)
})

it('não conta como novas as ações e as páginas que já estavam a caminho', async () => {
  mount()
  await act(async () => { await visitHit('s', hit(20)) })
  act(() => {
    useStore.getState().prependHistory('s', { events: [event(280)], before: 280, atStart: false }, 300)
    useStore.getState().applyWsMessage({ type: 'session_event', localId: 's', event: {
      kind: 'assistant', raw: {}, message: { role: 'assistant', content: [
        { type: 'thinking', thinking: 'pensando' }, { type: 'text', text: 'olá' },
      ] },
    } })
  })
  expect(document.querySelector('.visit-return')?.textContent).toContain('1 nova')
})

it('mostra os dois tipos de omissão e permite avançar mesmo sem eventos', async () => {
  fake(q => json(q.has('direction')
    ? { ...page(30), events: [], omitted: { pos: 30, count: 9 }, next: 300 }
    : { ...page(20), events: [], omittedLines: [{ pos: 20, bytes: 10 }] }))
  mount()
  await act(async () => { await visitHit('s', hit(20)) })
  await screen.findByText(/Trecho grande omitido · 10 B/)
  fireEvent.click(screen.getByText('Trazer seguintes'))
  await screen.findByText(/Grupo grande omitido · 9 eventos/)
  expect(screen.queryByText('Trazer seguintes')).toBeNull()
})

const question = { toolUseId: 'q1', questions: [{ header: 'Cor', question: 'Quais cores?', multiSelect: true,
  options: [{ label: 'Azul', description: '' }, { label: 'Verde', description: '' }] }] }

function pending(changes: Partial<SessionInfo>) {
  act(() => useStore.setState({ sessions: { s: { ...session, status: 'needs_attention', ...changes } } }))
}

it('responde aos dois painéis vivos que chegaram durante a visita, sem sair dela', async () => {
  mount()
  await act(async () => { await visitHit('s', hit(20)) })
  pending({ pendingQuestion: question, pendingPermissions: [{ requestId: 'r', toolUseId: 'p', toolName: 'Bash',
    input: { command: 'echo teste' }, rules: [], createdAt: Date.now(), expiresAt: Date.now() + 60000 }] })
  fireEvent.click(screen.getByLabelText('Azul'))
  fireEvent.click(screen.getByRole('button', { name: /enviar respostas/i }))
  expect(send).toHaveBeenCalledWith({ type: 'answer_question', localId: 's', toolUseId: 'q1', groups:[['Azul']], answers: { 'Quais cores?': 'Azul' } })
  fireEvent.click(screen.getByRole('button', { name: /permitir uma vez/i }))
  expect(send).toHaveBeenCalledWith({ type: 'answer_permission', localId: 's', requestId: 'r', decision: 'once' })
  expect(current()?.focus.key).toBe('p20')
})

it('preserva as opções e a resposta em elaboração ao visitar e voltar', async () => {
  pending({ pendingQuestion: question })
  mount()
  const option = screen.getByLabelText<HTMLInputElement>('Azul')
  fireEvent.click(option)
  fireEvent.click(screen.getByLabelText(/outra resposta/i))
  const free = screen.getByPlaceholderText<HTMLInputElement>(/escreva sua resposta/i)
  fireEvent.change(free, { target: { value: 'Violeta' } })
  await act(async () => { await visitHit('s', hit(20)) })
  expect(free.isConnected).toBe(true)
  fireEvent.click(document.querySelector('.visit-return')!)
  expect(screen.getByLabelText('Azul')).toBe(option)
  expect(option.checked).toBe(true)
  expect(free.value).toBe('Violeta')
})

it('mostra o dia do trecho e suas mudanças entre janelas e após omissão, ignorando o meio do turno', async () => {
  const dated = (pos: number, day: number) => ({ ...event(pos), at: new Date(2025, 10, day, 14).getTime() })
  fake(q => json(q.has('direction') ? { ...page(30), events: [dated(30, 8), dated(50, 8)], omittedLines: [{ pos: 40, bytes: 10 }] }
    : { ...page(10), events: [dated(10, 6), { ...dated(15, 5), midTurn: true }, dated(20, 6)], next: 30 }))
  mount()
  await act(async () => { await visitHit('s', hit(10)); await extendVisit('after') })
  await act(async () => { await visitHit('s', hit(20)) })
  const firstDay = document.querySelector('.history-visit .chat-day')!.textContent
  expect(document.querySelector('.visit-banner [role=status]')!.textContent).toBe('Você está vendo um trecho antigo · ' + firstDay)
  expect(Array.from(document.querySelectorAll('.history-visit .chat-day'), day => day.closest('.chat-entry')?.getAttribute('data-key')))
    .toEqual(['p10', 'p30', 'p50'])
})

function selectMessage(from: string, to = from) {
  const start = document.querySelector(from + ' [data-msg-text]')!
  const end = document.querySelector(to + ' [data-msg-text]')!
  const range = document.createRange()
  range.setStart(start, 0)
  range.setEnd(end, end.childNodes.length)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  return start
}

it('marca na visita com o mesmo texto, contexto e posição do chat ao vivo', async () => {
  const text = 'vamos continuar amanhã'
  useStore.setState({ chat: { s: [{ key: 'p300', kind: 'user_text', text }] } })
  fake(() => json({ ...page(20), events: [event(20, text), event(300, text)] }))
  mount()
  const mark = async (entry: string) => {
    await waitFor(() => expect(document.querySelector(entry + ' [data-msg-text]')).toBeTruthy())
    const msg = selectMessage(entry)
    const range = window.getSelection()!.getRangeAt(0)
    range.setStart(msg.firstChild!, 6)
    range.setEnd(msg.firstChild!, 15)
    fireEvent.contextMenu(msg, { button: 2 })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Adicionar às pendências' }))
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  }
  await mark('.chat-live [data-key="p300"]')
  await act(async () => { await visitHit('s', hit(20)) })
  await mark('.history-visit [data-key="p300"]')
  await mark('.history-visit [data-key="p20"]')
  const posts = vi.mocked(fetch).mock.calls.filter(([u, init]) => String(u).endsWith('/marks') && init?.method === 'POST')
    .map(([, init]) => JSON.parse(String(init?.body)))
  expect(posts).toHaveLength(3)
  expect(posts[0]).toMatchObject({ pos: 300, quote: 'continuar', prefix: 'vamos ', suffix: ' amanhã', engineSessionId: 'c', origin: 'message' })
  expect(posts[1]).toEqual(posts[0])
  expect(posts[2]).toEqual({ ...posts[0], pos: 20 })
  expect(current()?.focus.key).toBe('p20')
})

it('ignora seleção sobre uma lacuna e permite citar e referenciar sem sair', async () => {
  fake(() => json({ ...page(20), events: [event(20, 'antes'), event(40, 'depois')], omitted: { pos: 30, count: 5 } }))
  mount()
  await act(async () => { await visitHit('s', hit(20)) })
  const first = '.history-visit [data-key="p20"]'
  const last = '.history-visit [data-key="p40"]'
  fireEvent.contextMenu(selectMessage(first, last), { button: 2 })
  expect(screen.queryByRole('menu')).toBeNull()
  fireEvent.keyDown(selectMessage(first), { key: 'F10', shiftKey: true })
  fireEvent.click(screen.getByRole('menuitem', { name: 'Citar e responder' }))
  const field = document.querySelector<HTMLTextAreaElement>('.chat-compose__area')!
  expect(field.value).toContain('> antes')
  fireEvent.contextMenu(selectMessage(last), { button: 2 })
  expect(screen.queryByRole('menuitem', { name: 'Referenciar na mensagem' })).toBeNull()
  fireEvent.click(screen.getByRole('menuitem', { name: 'Conversar sobre' }))
  expect(useRefChips.getState().chips.s.at(-1)?.text).toBe('depois')
  expect(document.querySelector('.visit-banner [role=status]')!.textContent).toBe('Você está vendo um trecho antigo')
  expect(current()?.focus.key).toBe('p20')
  expect(send).not.toHaveBeenCalled()
})

it('não atribui uma marca viva sem posição a um texto repetido na visita', async () => {
  mount()
  await act(async () => { await visitHit('s', hit(20)) })
  act(() => useStore.getState().setMarks(1, 'claude', [{
    id: 1, projectId: 1, engine: 'claude', engineSessionId: 'c', pos: null, quote: 'continue',
    origin: 'message', state: 'open', prefix: '', suffix: '', everOpen: true, createdAt: '2026-12-30', doneAt: null,
  }]))
  fireEvent.contextMenu(selectMessage('.history-visit [data-key="p20"]'), { button: 2 })
  expect(screen.getByRole('menuitem', { name: 'Adicionar às pendências' })).toBeTruthy()
  expect(screen.queryByRole('menuitem', { name: 'Remover marca' })).toBeNull()
})

it('reconexão com seleção traz os eventos perdidos mesmo com a releitura de fim adiada', async () => {
  useStore.setState({ sessions: { s: { ...session, status: 'working' } } })
  mount()
  const entry = await waitFor(() => screen.getByText('continue'))
  document.getSelection()!.selectAllChildren(entry)
  vi.mocked(fetch).mockImplementation(async url => json(String(url).includes('/history')
    ? { before: 0, atStart: true, events: [event(300), event(310, 'recuperada')] } : []))
  act(() => useStore.getState().applyWsMessage({ type: 'session_status', localId: 's', status: 'idle', engineSessionId: 'c' }))
  expect(useStore.getState().historyLoadedFor.s).toBeUndefined()
  expect(document.getSelection()!.toString()).toContain('continue')
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/history'))).toHaveLength(0)
  act(() => useStore.getState().resyncOnReconnect())
  await waitFor(() => expect(useStore.getState().chat.s.at(-1)?.key).toBe('p310'))
})

it('voltar restaura a chave renomeada e o recuo após prepend durante a visita', async () => {
  useStore.setState({ chat: { s: [{ kind: 'user_text', key: 'l3', text: 'continue' }] } })
  mount()
  const el = screen.getByTestId('chat-scroll')
  await waitFor(() => screen.getByText('continue'))
  const box = (top: number, height: number) => ({ top, bottom: top + height, height } as DOMRect)
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(box(0, 100))
  vi.spyOn(el.querySelector('[data-key="l3"]')!, 'getBoundingClientRect').mockReturnValue(box(-10, 50))
  act(() => chatFollow.release())
  el.scrollTop = 100
  await act(async () => { await visitHit('s', hit(20)) })
  act(() => {
    const st = useStore.getState()
    st.setHistoryTail('s', { before: 300, atStart: false, events: [event(300)] }, 'c')
    st.prependHistory('s', { before: 200, atStart: true, events: [event(200)] }, 300)
  })
  await waitFor(() => expect(el.querySelector('[data-key="p300"]')).toBeTruthy())
  vi.spyOn(el.querySelector('[data-key="p300"]')!, 'getBoundingClientRect').mockImplementation(() => box(140 - el.scrollTop, 50))
  act(closeVisit)
  await waitFor(() => expect(el.scrollTop).toBe(150))
})
