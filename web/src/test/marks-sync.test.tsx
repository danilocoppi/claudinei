import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, render, renderHook, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { VirtuosoMockContext } from 'react-virtuoso'
import { progressKey, useStore } from '../store'
import { DEFAULT_APPEARANCE } from '../appearance'
import { WsContext } from '../wsContext'
import { ChatView } from '../components/ChatView'
import type { ChatItem, EngineMeta, OperatorMark, SessionInfo } from '../types'

vi.mock('../marks/api', () => ({
  fetchMarks: vi.fn(),
  patchMark: vi.fn(),
}))
import { fetchMarks, patchMark } from '../marks/api'
import { useMarks, useMarksSync, useMarksForPos, anchorMark } from '../marks/useMarks'
import { useMarksHighlight } from '../marks/paint'

/**
 * Marcas do operador na tela: o store por terminal (projeto + motor), mantido
 * pela mensagem `operator_marks` do WebSocket e relido ao montar e a cada
 * reconexão; a pintura pela CSS Custom Highlight API, agendada como a da busca;
 * e a âncora tardia da marca que nasceu numa mensagem ainda ao vivo.
 */
let seq = 0
const marca = (over: Partial<OperatorMark> = {}): OperatorMark => ({
  id: ++seq, projectId: 1, engine: 'claude', engineSessionId: 'conv-1', pos: 20,
  quote: 'trecho marcado', prefix: '', suffix: '', origin: 'message', state: 'open',
  everOpen: true, createdAt: '2026-12-11T10:00:00.000Z', doneAt: null, ...over,
})

beforeEach(() => {
  useStore.setState({ marks: {}, authStatus: 'ready' })
  vi.mocked(fetchMarks).mockReset()
  vi.mocked(patchMark).mockReset()
})

describe('marcas no store', () => {
  it('mensagem operator_marks atualiza useMarks do terminal', () => {
    const { result } = renderHook(() => useMarks(1, 'claude'))
    expect(result.current).toEqual([])
    const m = marca()
    act(() => { useStore.getState().applyWsMessage({ type: 'operator_marks', projectId: 1, engine: 'claude', marks: [m] }) })
    expect(result.current).toEqual([m])
    // Outro terminal não mexe neste.
    act(() => { useStore.getState().applyWsMessage({ type: 'operator_marks', projectId: 1, engine: 'codex', marks: [] }) })
    expect(result.current).toEqual([m])
    expect(useStore.getState().marks[progressKey(1, 'codex')]).toEqual([])
  })

  it('useMarksForPos: só as marcas da mensagem, na mesma conversa', () => {
    const a = marca({ pos: 20 })
    const b = marca({ pos: 30 })
    const c = marca({ pos: 20, engineSessionId: 'outra' })
    useStore.getState().setMarks(1, 'claude', [a, b, c])
    const { result } = renderHook(() => useMarksForPos(1, 'claude', 'conv-1', 20))
    expect(result.current).toEqual([a])
    const sem = renderHook(() => useMarksForPos(1, 'claude', 'conv-1', undefined))
    expect(sem.result.current).toEqual([])
  })

  it('useMarksSync lê ao montar e de novo a cada reconexão', async () => {
    const m = marca()
    vi.mocked(fetchMarks).mockResolvedValue([m])
    renderHook(() => useMarksSync(1, 'claude'))
    await waitFor(() => expect(useStore.getState().marks[progressKey(1, 'claude')]).toEqual([m]))
    expect(fetchMarks).toHaveBeenCalledTimes(1)
    act(() => { useStore.getState().resyncOnReconnect() })
    await waitFor(() => expect(fetchMarks).toHaveBeenCalledTimes(2))
  })

  it('leitura que chega depois de uma mensagem do WebSocket não a desfaz', async () => {
    let responder!: (v: OperatorMark[]) => void
    vi.mocked(fetchMarks).mockReturnValue(new Promise((r) => { responder = r }))
    renderHook(() => useMarksSync(1, 'claude'))
    const nova = marca({ quote: 'mais nova' })
    act(() => { useStore.getState().applyWsMessage({ type: 'operator_marks', projectId: 1, engine: 'claude', marks: [nova] }) })
    await act(async () => { responder([]) })
    expect(useStore.getState().marks[progressKey(1, 'claude')]).toEqual([nova])
  })
})

describe('pintura das marcas', () => {
  let pinturas: { nome: string; ranges: Range[] }[]
  let raiz: HTMLElement
  beforeEach(() => {
    vi.useFakeTimers()
    pinturas = []
    vi.stubGlobal('CSS', {
      highlights: {
        set: (nome: string, h: { r: Range[] }) => { pinturas.push({ nome, ranges: h.r }) },
        delete: () => {},
      },
    })
    vi.stubGlobal('Highlight', class { r: Range[]; constructor(...r: Range[]) { this.r = r } })
    raiz = document.createElement('div')
    raiz.innerHTML = ['l5', 'p10', 'p20']
      .map((k) => `<div class="chat-entry" data-key="${k}"><div class="markdown" data-msg-text=""><p>um trecho marcado aqui</p></div></div>`)
      .join('')
    document.body.appendChild(raiz)
  })
  afterEach(() => {
    raiz.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const pintar = (marks: OperatorMark[], onAnchor: (id: number, pos: number) => void = () => {}) =>
    renderHook(({ ms }) => {
      const ref = useRef<HTMLElement | null>(raiz)
      return useMarksHighlight(ref, ms, 'conv-1', onAnchor)
    }, { initialProps: { ms: marks } })
  const entradaDe = (r: Range) => (r.startContainer.parentElement!.closest('.chat-entry') as HTMLElement).dataset.key

  it('pinta op-mark-open só na entrada do pos certo, depois da espera', () => {
    pintar([marca({ pos: 20 }), marca({ pos: 20, engineSessionId: 'outra' })])
    expect(pinturas).toEqual([])
    act(() => { vi.advanceTimersByTime(120) })
    const abertas = pinturas.filter((p) => p.nome === 'op-mark-open')
    expect(abertas).toHaveLength(1)
    expect(abertas[0].ranges.map(entradaDe)).toEqual(['p20'])
    expect(abertas[0].ranges[0].toString()).toBe('trecho marcado')
  })

  it('feita vai para op-mark-done; uma pintura pendente por vez', () => {
    const { result } = pintar([marca({ pos: 10, state: 'done' })])
    result.current()
    result.current()
    act(() => { vi.advanceTimersByTime(120) })
    const feitas = pinturas.filter((p) => p.nome === 'op-mark-done')
    expect(feitas).toHaveLength(1)
    expect(feitas[0].ranges.map(entradaDe)).toEqual(['p10'])
  })

  it('sem marcas e nada pintado: o aviso da lista não agenda nada', () => {
    const { result } = pintar([])
    result.current()
    act(() => { vi.advanceTimersByTime(500) })
    expect(pinturas).toEqual([])
  })

  it('marca sem pos achada numa entrada confirmada → patchMark com o pos uma vez só', async () => {
    // Uma entrada confirmada só: a ao vivo (`l5`) não conta.
    raiz.querySelector('[data-key="p10"]')!.remove()
    const m = marca({ pos: null, prefix: 'um ', suffix: ' aqui' })
    useStore.getState().setMarks(1, 'claude', [m])
    vi.mocked(patchMark).mockReturnValue(new Promise(() => {}))
    const { result } = pintar([m], (id, pos) => anchorMark(1, id, pos))
    act(() => { vi.advanceTimersByTime(120) })
    result.current()
    act(() => { vi.advanceTimersByTime(120) })
    expect(patchMark).toHaveBeenCalledTimes(1)
    expect(patchMark).toHaveBeenCalledWith(1, m.id, { pos: 20 })
    // E já pinta onde achou.
    expect(pinturas.filter((p) => p.nome === 'op-mark-open').at(-1)!.ranges.map(entradaDe)).toEqual(['p20'])
  })

  /** Troca as entradas da raiz: `[chave, html do texto, balão do operador?]`. */
  const entradas = (...es: [string, string, boolean?][]) => {
    raiz.innerHTML = es.map(([k, html, balao]) => (balao
      ? `<div class="chat-entry" data-key="${k}"><div data-msg-text="" style="white-space: pre-wrap">${html}</div></div>`
      : `<div class="chat-entry" data-key="${k}"><div class="markdown" data-msg-text=""><p>${html}</p></div></div>`)).join('')
  }

  it('âncora tardia: a citação no balão do operador não ancora; a mensagem confirmada depois, sim', () => {
    // O operador marcou o trecho na mensagem ao vivo (`l7`) e citou o mesmo trecho num balão já confirmado.
    entradas(['p10', '&gt; trecho marcado\n\nPor que isso?', true], ['l7', 'Veja: um trecho marcado aqui no meio.'])
    const m = marca({ pos: null, prefix: 'Veja: um ', suffix: ' aqui no meio.' })
    const onAnchor = vi.fn()
    const { result } = pintar([m], onAnchor)
    act(() => { vi.advanceTimersByTime(120) })
    expect(onAnchor).not.toHaveBeenCalled()
    expect(pinturas.filter((p) => p.nome === 'op-mark-open').flatMap((p) => p.ranges)).toEqual([])
    // A mensagem ao vivo vira confirmada (`p20`): ancora ali.
    entradas(['p10', '&gt; trecho marcado\n\nPor que isso?', true], ['p20', 'Veja: um trecho marcado aqui no meio.'])
    result.current()
    act(() => { vi.advanceTimersByTime(120) })
    expect(onAnchor).toHaveBeenCalledTimes(1)
    expect(onAnchor).toHaveBeenCalledWith(m.id, 20)
    expect(pinturas.filter((p) => p.nome === 'op-mark-open').at(-1)!.ranges.map(entradaDe)).toEqual(['p20'])
  })

  it('âncora tardia: trecho no começo da mensagem não ancora na citação que repete o que vem depois', () => {
    entradas(['p10', '&gt; trecho marcado no começo da fala\n\nPor quê?', true], ['l7', 'trecho marcado no começo da fala.'])
    const m = marca({ pos: null, prefix: '', suffix: ' no começo da fala.' })
    const onAnchor = vi.fn()
    pintar([m], onAnchor)
    act(() => { vi.advanceTimersByTime(120) })
    expect(onAnchor).not.toHaveBeenCalled()
  })

  it('âncora tardia: trecho curto e repetido ancora onde o contexto bate', () => {
    entradas(['p10', 'sim, sim e não'], ['p20', 'eu disse sim ao plano, sim'])
    const m = marca({ pos: null, quote: 'sim', prefix: 'eu disse ', suffix: ' ao plano' })
    const onAnchor = vi.fn()
    pintar([m], onAnchor)
    act(() => { vi.advanceTimersByTime(120) })
    expect(onAnchor).toHaveBeenCalledWith(m.id, 20)
    const r = pinturas.filter((p) => p.nome === 'op-mark-open').at(-1)!.ranges[0]
    expect(entradaDe(r)).toBe('p20')
    expect(r.startOffset).toBe('eu disse '.length)
  })

  it('marca sem pos achada em duas mensagens confirmadas não ancora', () => {
    const m = marca({ pos: null, prefix: 'um ', suffix: ' aqui' })
    const onAnchor = vi.fn()
    pintar([m], onAnchor)
    act(() => { vi.advanceTimersByTime(120) })
    expect(onAnchor).not.toHaveBeenCalled()
  })
})

describe('a conversa principal pinta as marcas do terminal', () => {
  const CLAUDE: EngineMeta = {
    id: 'claude', label: 'Claude Code', icon: 'claude', models: [''], efforts: ['auto'],
    permissions: ['default'], slashSource: 'protocol', slashCommands: [],
  }
  const sess: SessionInfo = { localId: 's1', projectId: 1, status: 'working', engineSessionId: 'conv-1', updatedAt: 'x', engine: 'claude' }
  const fala = (pos: number, text: string): ChatItem => ({ kind: 'assistant_text', text, key: `p${pos}` })
  let pinturas: { nome: string; ranges: Range[] }[]
  beforeEach(() => {
    pinturas = []
    vi.stubGlobal('CSS', {
      highlights: {
        set: (nome: string, h: { r: Range[] }) => { pinturas.push({ nome, ranges: h.r }) },
        delete: () => {},
      },
    })
    vi.stubGlobal('Highlight', class { r: Range[]; constructor(...r: Range[]) { this.r = r } })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })))
    useStore.setState({
      projects: [{ id: 1, name: 'Alpha', path: '/a', color: '#fff', icon: '📁' }],
      groups: [], sectors: [], schedules: [],
      sessions: { s1: sess },
      chat: { s1: [fala(10, 'primeira com trecho marcado'), fala(20, 'segunda com trecho marcado')] },
      unread: {}, streaming: {}, historyLoadedFor: { s1: 'conv-1' },
      historyCursor: { s1: { before: 0, atStart: true, conv: 'conv-1' } }, folds: {}, orphanResults: {}, find: null,
      view: 'chat', activeLocalId: 's1', engines: [CLAUDE], appearance: DEFAULT_APPEARANCE,
      me: { setupRequired: false, id: 1, username: 'u', isAdmin: true },
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const esperar = (ms = 300) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

  it('pinta só na mensagem da marca; o streaming não repinta', async () => {
    const m = marca({ pos: 20 })
    vi.mocked(fetchMarks).mockResolvedValue([m])
    render(
      <VirtuosoMockContext.Provider value={{ viewportHeight: 600, itemHeight: 60 }}>
        <WsContext.Provider value={{ send: () => {} } as never}><ChatView /></WsContext.Provider>
      </VirtuosoMockContext.Provider>,
    )
    expect(fetchMarks).toHaveBeenCalledWith(1, 'claude')
    await waitFor(() => expect(pinturas.some((p) => p.nome === 'op-mark-open')).toBe(true))
    const abertas = pinturas.filter((p) => p.nome === 'op-mark-open')
    const ultima = abertas.at(-1)!.ranges
    expect(ultima.map((r) => (r.startContainer.parentElement!.closest('.chat-entry') as HTMLElement).dataset.key)).toEqual(['p20'])
    const antes = pinturas.length
    // O texto que vai chegando (streaming) não repinta: a faixa montada não muda.
    for (const text of ['mais ', 'um ', 'pedaço']) {
      act(() => { useStore.getState().applyWsMessage({ type: 'session_event', localId: 's1', event: { kind: 'stream', text } }) })
    }
    await esperar()
    expect(pinturas.length, 'streaming não repinta').toBe(antes)
  })
})

it('mensagens da extra não sobrescrevem as marcas e o progresso da padrão',()=>{
  const send=useStore.getState().applyWsMessage
  for(const tabId of [undefined,'segunda']){
    const envelope={projectId:308,engine:'codex',tabId}
    send({...envelope,type:'operator_marks',marks:[{id:tabId?2:1}]})
    send({...envelope,type:'progress',progress:{title:tabId??'principal'}})
  }
  for(const [key,id,title] of [['308:codex',1,'principal'],['308:codex:segunda',2,'segunda']] as const) {
    expect(useStore.getState().marks[key]?.[0]?.id).toBe(id)
    expect(useStore.getState().progress[key]).toMatchObject({title})
  }
})
