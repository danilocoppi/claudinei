import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react'
import { VirtuosoMockContext } from 'react-virtuoso'
import { ChatView } from '../components/ChatView'
import { WsContext } from '../wsContext'
import { useStore } from '../store'
import { DEFAULT_APPEARANCE } from '../appearance'
import type { ChatItem, ClaudeEvent, EngineMeta, HistoryPage, SessionInfo } from '../types'

/**
 * A conversa numa lista virtual (react-virtuoso). O jsdom não tem layout: o
 * `VirtuosoMockContext` fixa a altura da janela e de cada item, e a rolagem do
 * operador é simulada plantando `scrollTop`/`scrollHeight` na caixa e
 * disparando `scroll`, como faz o navegador.
 */
/**
 * A lista também solta o fim sem `scroll`: no navegador, o conteúdo que cresce
 * abaixo da tela (um grupo de ações que abre) faz a lista avisar que a tela
 * saiu do fim. O jsdom não tem layout para isso acontecer; a lista de verdade
 * continua sendo usada, e o teste só guarda o aviso (`atBottomStateChange`)
 * que a ChatView entregou a ela, para dá-lo como a lista daria.
 */
const lista = vi.hoisted(() => ({
  avisaFim: null as ((noFim: boolean) => void) | null,
  alturaTotal: null as ((h: number) => void) | null,
}))
vi.mock('react-virtuoso', async (original) => {
  const m = await original<typeof import('react-virtuoso')>()
  const { forwardRef, createElement } = await import('react')
  const Virtuoso = forwardRef<unknown, { atBottomStateChange?: (noFim: boolean) => void; totalListHeightChanged?: (h: number) => void }>((props, ref) => {
    lista.avisaFim = props.atBottomStateChange ?? null
    lista.alturaTotal = props.totalListHeightChanged ?? null
    return createElement(m.Virtuoso as never, { ...props, ref })
  })
  return { ...m, Virtuoso }
})

const CLAUDE: EngineMeta = {
  id: 'claude', label: 'Claude Code', icon: 'claude', models: [''], efforts: ['auto'],
  permissions: ['default'], slashSource: 'protocol', slashCommands: [],
}
const sess: SessionInfo = { localId: 's1', projectId: 1, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' }
const ws = { send: () => {} } as never

const ALTURA_JANELA = 600
const ALTURA_ITEM = 60
/** Posição (byte) do primeiro item na tela: as páginas antigas vêm antes dela. */
const TOPO = 100_000

const fala = (pos: number): ChatItem => ({ kind: 'assistant_text', text: `fala ${pos}`, key: `p${pos}` })
const acao = (pos: number): ChatItem => ({ kind: 'tool_call', id: `t${pos}`, name: 'Bash', input: {}, result: 'ok', key: `p${pos}` })
const conversa = (n: number, primeiro = TOPO) => Array.from({ length: n }, (_, i) => fala(primeiro + i * 10))

const evFala = (pos: number): ClaudeEvent =>
  ({ kind: 'assistant', pos, message: { role: 'assistant', content: [{ type: 'text', text: `antiga ${pos}` }] }, raw: {} })
const evPedido = (pos: number): ClaudeEvent =>
  ({ kind: 'user', pos, message: { role: 'user', content: [{ type: 'text', text: `pedido ${pos}` }] }, raw: {} })
const evAcao = (pos: number): ClaudeEvent =>
  ({ kind: 'assistant', pos, message: { role: 'assistant', content: [{ type: 'tool_use', id: `t${pos}`, name: 'Bash', input: {} }] }, raw: {} })

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
const historyCalls = () =>
  (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
    .map(([url]) => String(url)).filter((u) => u.includes('/history'))

const esperar = (ms = 300) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

// Os ensaios originais usam uma fala por linha e medem os índices do modo sem dobra.
function preparar(items: ChatItem[], cursor = { before: TOPO, atStart: false, conv: 'c' }, status: SessionInfo['status'] = 'idle', collapseSteps = false) {
  useStore.setState({
    projects: [{ id: 1, name: 'Alpha', path: '/a', color: '#fff', icon: '📁' }],
    groups: [], sectors: [], schedules: [], sessions: { s1: { ...sess, status } },
    chat: { s1: items }, unread: {}, streaming: {}, historyLoadedFor: { s1: 'c' },
    historyCursor: { s1: cursor }, folds: {}, orphanResults: {},
    view: 'chat', activeLocalId: 's1', engines: [CLAUDE], appearance: { ...DEFAULT_APPEARANCE, collapseSteps },
    me: { setupRequired: false, id: 1, username: 'u', isAdmin: true },
  })
}

async function montar() {
  render(
    <VirtuosoMockContext.Provider value={{ viewportHeight: ALTURA_JANELA, itemHeight: ALTURA_ITEM }}>
      <WsContext.Provider value={ws}><ChatView /></WsContext.Provider>
    </VirtuosoMockContext.Provider>,
  )
  await esperar()
}

const caixa = () => screen.getByTestId('chat-scroll')
const chaves = () => [...document.querySelectorAll<HTMLElement>('.chat-entry')].map((e) => e.dataset.key!)

/** O operador rola até `top` (px a partir do começo da lista). */
async function rolar(top: number) {
  const el = caixa()
  const total = useStore.getState().chat.s1.length * ALTURA_ITEM
  for (const [k, v] of Object.entries({ scrollTop: top, scrollHeight: total, clientHeight: ALTURA_JANELA })) {
    Object.defineProperty(el, k, { value: v, configurable: true, writable: true })
  }
  fireEvent.scroll(el)
  await esperar()
}

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json([]))
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('a conversa numa lista virtual', () => {
  it('com 3000 itens monta só os perto da tela', async () => {
    preparar(conversa(3000))
    await montar()
    const n = document.querySelectorAll('.chat-entry').length
    expect(n).toBeGreaterThan(0)
    expect(n).toBeLessThan(60)
    // Abre no fim da conversa.
    expect(chaves().at(-1)).toBe(`p${TOPO + 2999 * 10}`)
  })

  it('o histórico que chega depois de abrir também abre no fim', async () => {
    preparar([])
    await montar()
    act(() => { useStore.setState({ chat: { s1: conversa(300) } }) })
    await esperar()
    expect(chaves().at(-1)).toBe(`p${TOPO + 299 * 10}`)
    expect(screen.queryByTestId('chat-tofoot')).toBeNull()
  })

  it('chegar ao topo pede a página anterior com before do cursor e limit 200', async () => {
    preparar(conversa(100))
    // O pedido fica pendente: enquanto isso, nenhum outro sai.
    let responder = (_r: Response) => {}
    vi.mocked(globalThis.fetch).mockImplementation(() => new Promise((r) => { responder = r }))
    await montar()
    await rolar(0)
    expect(historyCalls()).toEqual([`/api/sessions/s1/history?before=${TOPO}&limit=200`])
    expect(screen.getByText('carregando mensagens anteriores…')).toBeTruthy()
    await rolar(ALTURA_ITEM * 40)
    await rolar(0)
    expect(historyCalls(), 'um pedido por vez').toHaveLength(1)
    responder(json({ events: [], before: 0, atStart: true }))
    await esperar()
    expect(screen.queryByText('carregando mensagens anteriores…')).toBeNull()
  })

  it('acrescentar no topo mantém o item que estava na tela', async () => {
    preparar(conversa(100))
    const pagina: HistoryPage = { events: Array.from({ length: 30 }, (_, i) => evFala(1000 + i * 10)), before: 1000, atStart: false }
    vi.mocked(globalThis.fetch).mockImplementation(async (url) => json(String(url).includes('/history') ? pagina : []))
    await montar()
    await rolar(0)
    const antes = chaves()
    expect(antes[0]).toBe(`p${TOPO}`)
    // Chegaram 30 itens acima; a tela continua nos mesmos itens.
    await esperar()
    expect(useStore.getState().chat.s1).toHaveLength(130)
    const depois = chaves()
    expect(depois).toEqual(expect.arrayContaining(antes))
    expect(depois.at(-1)).toBe(antes.at(-1))
    expect(useStore.getState().historyCursor.s1).toMatchObject({ before: 1000, atStart: false })
  })

  it('acrescentar no topo com fusão de grupo de ações mantém o item que estava na tela', async () => {
    // Na tela, o topo é um grupo de ações; a página antiga termina em ações, que
    // entram no MESMO grupo — 3 itens novos, mas só 1 nó novo (o pedido).
    preparar([acao(TOPO), acao(TOPO + 10), acao(TOPO + 20), ...conversa(100, TOPO + 30)])
    const pagina: HistoryPage = { events: [evPedido(1000), evAcao(1010), evAcao(1020)], before: 1000, atStart: true }
    vi.mocked(globalThis.fetch).mockImplementation(async (url) => json(String(url).includes('/history') ? pagina : []))
    await montar()
    await rolar(0)
    const antes = chaves()
    expect(antes[0]).toBe(`g:p${TOPO}`)
    await esperar()
    expect(useStore.getState().chat.s1).toHaveLength(106)
    const depois = chaves()
    // O grupo do topo agora começa na ação antiga, e continua na tela no mesmo lugar.
    expect(depois).toContain('g:p1010')
    expect(depois.at(-1)).toBe(antes.at(-1))
    expect(depois).toEqual(expect.arrayContaining(antes.slice(1)))
  })

  it('página que só engorda o grupo do topo segue para a anterior', async () => {
    // Turno longo de ações: a página antiga só traz ações, que entram no grupo
    // do topo. Nenhum nó novo: a lista não avisaria o topo de novo, e a tela
    // ficaria parada sem o resto da conversa.
    preparar([acao(TOPO), acao(TOPO + 10), acao(TOPO + 20), ...conversa(100, TOPO + 30)])
    const paginas: Record<string, HistoryPage> = {
      [TOPO]: { events: [evAcao(2000), evAcao(2010)], before: 2000, atStart: false },
      2000: { events: [evPedido(1000), evAcao(1010)], before: 1000, atStart: true },
    }
    vi.mocked(globalThis.fetch).mockImplementation(async (url) => {
      const before = new URL(String(url), 'http://x').searchParams.get('before')
      return json(String(url).includes('/history') ? paginas[before!] : [])
    })
    await montar()
    await rolar(0)
    await esperar()
    expect(historyCalls()).toEqual([
      `/api/sessions/s1/history?before=${TOPO}&limit=200`,
      '/api/sessions/s1/history?before=2000&limit=200',
    ])
    expect(useStore.getState().chat.s1.map((it) => it.key).slice(0, 2)).toEqual(['p1000', 'p1010'])
    expect(useStore.getState().historyCursor.s1.atStart).toBe(true)
  })

  /** Páginas só de ações, sempre engordando o grupo do topo; o começo fica 10 páginas acima. */
  const sóAções = async (url: unknown) => {
    if (!String(url).includes('/history')) return json([])
    const before = Number(new URL(String(url), 'http://x').searchParams.get('before'))
    return json({ events: [evAcao(before - 20), evAcao(before - 10)], before: before - 20, atStart: before - 20 <= TOPO - 200 })
  }

  it('a sequência de páginas que só engordam o grupo para em 5 e espera voltar ao topo', async () => {
    preparar([acao(TOPO), acao(TOPO + 10), acao(TOPO + 20), ...conversa(100, TOPO + 30)])
    vi.mocked(globalThis.fetch).mockImplementation(sóAções)
    await montar()
    await rolar(0)
    await esperar(600)
    expect(historyCalls()).toHaveLength(5)
    // Saiu do topo e voltou: segue de onde parou.
    await rolar(ALTURA_ITEM * 40)
    await rolar(0)
    await esperar(600)
    expect(historyCalls()).toHaveLength(10)
    expect(historyCalls()[5]).toBe(`/api/sessions/s1/history?before=${TOPO - 100}&limit=200`)
    expect(useStore.getState().historyCursor.s1.atStart).toBe(true)
  })

  it('passado o teto da sequência, o topo oferece carregar mais; o clique segue de onde parou', async () => {
    preparar([acao(TOPO), acao(TOPO + 10), acao(TOPO + 20), ...conversa(100, TOPO + 30)])
    vi.mocked(globalThis.fetch).mockImplementation(sóAções)
    await montar()
    await rolar(0)
    await esperar(600)
    expect(historyCalls()).toHaveLength(5)
    expect(screen.queryByText('carregando mensagens anteriores…')).toBeNull()
    fireEvent.click(screen.getByText('carregar mensagens anteriores'))
    await esperar(600)
    expect(historyCalls()).toHaveLength(10)
    expect(historyCalls()[5]).toBe(`/api/sessions/s1/history?before=${TOPO - 100}&limit=200`)
    // Chegou ao começo: o convite some e fica o aviso do começo.
    expect(screen.queryByText('carregar mensagens anteriores')).toBeNull()
    expect(screen.getByText('início da conversa')).toBeTruthy()
  })

  it('depois de uma falha, o topo oferece carregar mais; o clique tenta de novo', async () => {
    preparar(conversa(100))
    let falhas = 1
    vi.mocked(globalThis.fetch).mockImplementation(async (url) => {
      if (!String(url).includes('/history')) return json([])
      if (falhas-- > 0) throw new Error('rede caiu')
      return json({ events: [evFala(1000)], before: 1000, atStart: false })
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await montar()
    await rolar(0)
    await esperar(600)
    expect(historyCalls()).toHaveLength(1)
    fireEvent.click(screen.getByText('carregar mensagens anteriores'))
    await esperar(600)
    expect(historyCalls()).toHaveLength(2)
    expect(useStore.getState().chat.s1).toHaveLength(101)
    // A página entrou: o topo volta a pedir sozinho, sem convite.
    expect(screen.queryByText('carregar mensagens anteriores')).toBeNull()
  })

  it('a sequência para quando o operador troca de terminal', async () => {
    preparar([acao(TOPO), acao(TOPO + 10), acao(TOPO + 20), ...conversa(100, TOPO + 30)])
    let responder = () => {}
    // Só o histórico fica pendente: os turnos do desfazer, que o terminal novo
    // também pede ao abrir, não podem tomar o lugar do `responder`.
    vi.mocked(globalThis.fetch).mockImplementation((url) => !String(url).includes('/history')
      ? Promise.resolve(json([]))
      : new Promise((r) => { responder = () => r(sóAções(url)) }))
    await montar()
    await rolar(0)
    expect(historyCalls()).toHaveLength(1)
    act(() => {
      useStore.setState((s) => ({
        sessions: { ...s.sessions, s2: { ...sess, localId: 's2' } },
        chat: { ...s.chat, s2: conversa(10) }, historyLoadedFor: { ...s.historyLoadedFor, s2: 'c' },
        historyCursor: { ...s.historyCursor, s2: { before: TOPO, atStart: true, conv: 'c' } },
        activeLocalId: 's2',
      }))
    })
    await act(async () => { responder(); await new Promise((r) => setTimeout(r, 600)) })
    expect(historyCalls()).toHaveLength(1)
    // A página que já estava a caminho entrou na conversa dela.
    expect(useStore.getState().historyCursor.s1.before).toBe(TOPO - 20)
  })

  it('no começo mostra "início da conversa" e não pede mais', async () => {
    preparar(conversa(100), { before: TOPO, atStart: true, conv: 'c' })
    await montar()
    await rolar(0)
    expect(screen.getByText('início da conversa')).toBeTruthy()
    expect(historyCalls()).toEqual([])
  })

  it('falha ao pedir a página anterior: não marca o começo e tenta de novo ao voltar ao topo', async () => {
    preparar(conversa(100))
    let falhas = 1
    vi.mocked(globalThis.fetch).mockImplementation(async (url) => {
      if (!String(url).includes('/history')) return json([])
      if (falhas-- > 0) throw new Error('rede caiu')
      return json({ events: [evFala(1000)], before: 1000, atStart: true })
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await montar()
    await rolar(0)
    await esperar(600)
    // Parado no topo, sem nova tentativa em laço.
    expect(historyCalls()).toHaveLength(1)
    expect(useStore.getState().historyCursor.s1.atStart).toBe(false)
    expect(screen.queryByText('carregando mensagens anteriores…')).toBeNull()
    expect(screen.queryByText('início da conversa')).toBeNull()
    // Saiu do topo e voltou: tenta outra vez, e agora a página entra.
    await rolar(ALTURA_ITEM * 40)
    await rolar(0)
    expect(historyCalls()).toHaveLength(2)
    expect(historyCalls()[1]).toBe(`/api/sessions/s1/history?before=${TOPO}&limit=200`)
    expect(useStore.getState().chat.s1).toHaveLength(101)
    expect(screen.getByText('início da conversa')).toBeTruthy()
  })

  it('grudado no fim acompanha item novo; solto não', async () => {
    preparar(conversa(100))
    await montar()
    const novos = (pos: number, n = 1) => act(() => {
      useStore.setState((s) => ({ chat: { s1: [...s.chat.s1, ...conversa(n, pos)] } }))
    })
    // Mais itens do que a sobra montada abaixo da tela (600px): só aparece o
    // último se a tela desceu junto.
    novos(900_000, 20)
    await esperar()
    expect(chaves().at(-1)).toBe(`p${900_000 + 19 * 10}`)

    await rolar(ALTURA_ITEM * 20)
    expect(screen.getByTestId('chat-tofoot')).toBeTruthy()
    novos(950_000)
    await esperar()
    expect(chaves()).not.toContain('p950000')
  })

  it('a medição da rajada não solta o fim, mas o gesto durante a rajada solta', async () => {
    preparar(conversa(100))
    await montar()
    const el = caixa()
    const append = () => act(() => {
      useStore.setState((s) => ({ chat: { s1: [...s.chat.s1, ...conversa(3, 900_000 + s.chat.s1.length * 10)] } }))
    })
    append()
    Object.defineProperty(el, 'scrollHeight', { value: 6000, configurable: true })
    act(() => lista.avisaFim!(false))
    expect(screen.queryByTestId('chat-tofoot')).toBeNull()
    expect(el.scrollTop).toBe(6000)
    fireEvent.wheel(el, { deltaY: -800 })
    el.scrollTop = 4200
    fireEvent.scroll(el)
    append()
    act(() => lista.avisaFim!(false))
    expect(screen.getByTestId('chat-tofoot')).toBeTruthy()
    expect(el.scrollTop).toBe(4200)
  })

  it('chat-tofoot volta ao fim e volta a acompanhar', async () => {
    preparar(conversa(100))
    await montar()
    await rolar(ALTURA_ITEM * 20)
    expect(chaves()).not.toContain(`p${TOPO + 99 * 10}`)
    fireEvent.click(screen.getByTestId('chat-tofoot'))
    await esperar()
    expect(chaves().at(-1)).toBe(`p${TOPO + 99 * 10}`)
    expect(screen.queryByTestId('chat-tofoot')).toBeNull()
    act(() => { useStore.setState((s) => ({ chat: { s1: [...s.chat.s1, ...conversa(20, 900_000)] } })) })
    await esperar()
    expect(chaves().at(-1)).toBe(`p${900_000 + 19 * 10}`)
  })
})

/**
 * O texto do streaming cresce no rodapé da lista, não num item: a biblioteca só
 * acompanha item novo ou item que cresce. O rodapé que cresce com a tela presa
 * no fim puxa a rolagem junto; com o operador lendo mais acima, não.
 */
describe('o rodapé que cresce durante o streaming', () => {
  type Cb = (entries: { target: Element; contentRect: { height: number } }[]) => void
  let observados: { cb: Cb; alvo: Element }[]
  beforeEach(() => {
    observados = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(private cb: Cb) {}
      observe(alvo: Element) { observados.push({ cb: this.cb, alvo }) }
      unobserve() {}
      disconnect() { observados = observados.filter((o) => o.cb !== this.cb) }
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  const rodape = () => document.querySelector('.chat-scroll__inner--bottom')!
  const cresce = (altura: number) => act(() => {
    for (const o of observados.filter((o) => o.alvo === rodape())) o.cb([{ target: o.alvo, contentRect: { height: altura } }])
  })
  /** Caixa com geometria controlada: devolve o scrollTop que a tela recebeu. */
  const geometria = (scrollTop: number, scrollHeight: number) => {
    const el = caixa()
    let top = scrollTop
    Object.defineProperty(el, 'scrollTop', { get: () => top, set: (v: number) => { top = v }, configurable: true })
    Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true, writable: true })
    Object.defineProperty(el, 'clientHeight', { value: ALTURA_JANELA, configurable: true })
    return { top: () => top, altura: (h: number) => Object.defineProperty(el, 'scrollHeight', { value: h, configurable: true }) }
  }

  it('preso no fim, o streaming que cresce mantém a tela no fim', async () => {
    preparar(conversa(100), undefined, 'working')
    await montar()
    act(() => useStore.getState().applyWsMessage({ type: 'session_event', localId: 's1', event: { kind: 'stream', text: 'linha 1', raw: {} } }))
    expect(screen.getByTestId('streaming-preview')).toBeTruthy()
    expect(observados.some((o) => o.alvo === rodape()), 'o rodapé não é observado').toBe(true)
    cresce(20)
    const g = geometria(6000 - ALTURA_JANELA, 6000)
    g.altura(6040)
    cresce(60)
    expect(g.top()).toBe(6040)
  })

  it('lendo mais acima, o streaming que cresce não puxa a tela', async () => {
    preparar(conversa(100), undefined, 'working')
    await montar()
    cresce(20)
    await rolar(ALTURA_ITEM * 20)
    const g = geometria(ALTURA_ITEM * 20, 6000)
    g.altura(6040)
    cresce(60)
    expect(g.top()).toBe(ALTURA_ITEM * 20)
  })
})

/**
 * A coluna da direita que abre ou fecha (o `browser_open` do agente, Alt+B, o
 * Acompanhamento) muda a LARGURA da rolagem: o texto refaz as quebras de linha,
 * a altura da conversa muda e a tela deixava de estar no fim. Presa no fim
 * antes da mudança, a tela volta ao fim; lendo mais acima, fica onde estava.
 */
describe('a largura da rolagem que muda', () => {
  type Cb = (entries: { target: Element; contentRect: { width: number; height: number } }[]) => void
  let observados: { cb: Cb; alvo: Element }[]
  beforeEach(() => {
    observados = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(private cb: Cb) {}
      observe(alvo: Element) { observados.push({ cb: this.cb, alvo }) }
      unobserve() {}
      disconnect() { observados = observados.filter((o) => o.cb !== this.cb) }
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  /** Caixa com geometria controlada (largura, altura do conteúdo, posição). */
  const geometria = (scrollTop: number, scrollHeight: number, largura: number) => {
    const el = caixa()
    let top = scrollTop
    Object.defineProperty(el, 'scrollTop', { get: () => top, set: (v: number) => { top = v }, configurable: true })
    Object.defineProperty(el, 'clientHeight', { value: ALTURA_JANELA, configurable: true })
    const medir = (h: number, w: number) => {
      Object.defineProperty(el, 'scrollHeight', { value: h, configurable: true })
      Object.defineProperty(el, 'clientWidth', { value: w, configurable: true })
    }
    medir(scrollHeight, largura)
    return { top: () => top, medir }
  }
  /** O observador da caixa de rolagem avisa o tamanho atual dela. */
  const redimensiona = (largura: number, altura = ALTURA_JANELA) => act(() => {
    for (const o of observados.filter((o) => o.alvo === caixa())) {
      o.cb([{ target: o.alvo, contentRect: { width: largura, height: altura } }])
    }
  })

  it('presa no fim, a coluna que abre devolve a tela ao fim', async () => {
    preparar(conversa(100))
    await montar()
    expect(observados.some((o) => o.alvo === caixa()), 'a caixa de rolagem não é observada').toBe(true)
    const g = geometria(6000 - ALTURA_JANELA, 6000, 800)
    fireEvent.scroll(caixa())
    redimensiona(800)
    // A coluna abre: a rolagem estreita, o texto quebra em mais linhas e a
    // conversa cresce sem a posição andar.
    g.medir(7200, 500)
    // O `scroll` que o próprio reflow provoca não conta como "saiu do fim".
    fireEvent.scroll(caixa())
    redimensiona(500)
    expect(g.top()).toBe(7200)
  })

  it('presa no fim, a coluna que fecha também devolve a tela ao fim', async () => {
    preparar(conversa(100))
    await montar()
    const g = geometria(7200 - ALTURA_JANELA, 7200, 500)
    fireEvent.scroll(caixa())
    redimensiona(500)
    // Mais largura: menos linhas e a conversa encolhe. A ancoragem de rolagem
    // do navegador segura o trecho que estava na tela e deixa a posição no meio.
    g.medir(6600, 800)
    caixa().scrollTop = 5500
    fireEvent.scroll(caixa())
    redimensiona(800)
    expect(g.top()).toBe(6600)
  })

  it('presa no fim, a coluna que fecha: a lista que remede e recua logo depois não tira a tela do fim', async () => {
    preparar(conversa(100))
    await montar()
    const g = geometria(7200 - ALTURA_JANELA, 7200, 500)
    fireEvent.scroll(caixa())
    redimensiona(500)
    g.medir(6600, 800)
    fireEvent.scroll(caixa())
    redimensiona(800)
    expect(g.top()).toBe(6600)
    // 15–30 ms depois, no navegador, a lista remede os itens, recua a posição
    // para manter o item do topo (11323→10223 no ensaio) e avisa a altura
    // total nova: a tela volta ao fim.
    caixa().scrollTop = 5600
    fireEvent.scroll(caixa())
    g.medir(7400, 800)
    act(() => lista.alturaTotal!(7400))
    expect(g.top()).toBe(7400)
  })

  it('o operador que rola logo depois da troca de largura não é puxado de volta', async () => {
    preparar(conversa(100))
    await montar()
    const g = geometria(7200 - ALTURA_JANELA, 7200, 500)
    fireEvent.scroll(caixa())
    redimensiona(500)
    g.medir(6600, 800)
    fireEvent.scroll(caixa())
    redimensiona(800)
    fireEvent.wheel(caixa())
    caixa().scrollTop = 5000
    fireEvent.scroll(caixa())
    g.medir(7400, 800)
    act(() => lista.alturaTotal!(7400))
    expect(g.top()).toBe(5000)
  })

  it('lendo mais acima, a largura que muda não leva a tela ao fim', async () => {
    preparar(conversa(100))
    await montar()
    await rolar(ALTURA_ITEM * 20)
    const g = geometria(ALTURA_ITEM * 20, 6000, 800)
    redimensiona(800)
    g.medir(7200, 500)
    fireEvent.scroll(caixa())
    redimensiona(500)
    expect(g.top()).toBe(ALTURA_ITEM * 20)
  })

  it('só a altura que muda não mexe na tela (o rodapé e a lista cuidam dela)', async () => {
    preparar(conversa(100))
    await montar()
    const g = geometria(6000 - ALTURA_JANELA, 6000, 800)
    fireEvent.scroll(caixa())
    redimensiona(800)
    g.medir(6400, 800)
    redimensiona(800, ALTURA_JANELA - 100)
    expect(g.top()).toBe(6000 - ALTURA_JANELA)
  })

  it('a lista que soltou o fim sem rolagem não volta a prender quando a largura muda', async () => {
    preparar(conversa(100))
    await montar()
    const g = geometria(6000 - ALTURA_JANELA, 6000, 800)
    fireEvent.scroll(caixa())
    redimensiona(800)
    // O operador, no fim, abre um grupo de ações: a conversa cresce abaixo da
    // tela sem nenhum `scroll`, e a lista avisa que a tela saiu do fim.
    g.medir(6400, 800)
    act(() => lista.avisaFim!(false))
    expect(screen.getByTestId('chat-tofoot')).toBeTruthy()
    // A coluna abre em seguida: quem lia o grupo aberto fica onde estava.
    g.medir(7000, 500)
    fireEvent.scroll(caixa())
    redimensiona(500)
    expect(g.top()).toBe(6000 - ALTURA_JANELA)
  })

  it('o observador da caixa sai junto com a conversa', async () => {
    preparar(conversa(100))
    await montar()
    const el = caixa()
    expect(observados.some((o) => o.alvo === el)).toBe(true)
    cleanup()
    expect(observados.some((o) => o.alvo === el), 'o observador ficou ligado depois de desmontar').toBe(false)
  })
})

describe('passos concluídos', () => {
  const cursor = { before: 0, atStart: true, conv: 'c' }
  const finish = () => act(() => useStore.setState({ sessions: { s1: sess } }))
  it('adiar enquanto lê acima, recolher ao voltar ao fim', async () => {
    preparar(conversa(30), cursor, 'working', true)
    await montar()
    act(() => lista.avisaFim!(false))
    finish()
    await esperar()
    expect(chaves()).toContain('p100280')
    act(() => lista.avisaFim!(true))
    await esperar()
    expect(chaves()).toEqual(['s:p100000', 'p100290'])
  })

  it('adiar com seleção de texto, inclusive na confirmação das chaves', async () => {
    preparar(conversa(4).map((x, i) => ({ ...x, key: 'l' + i })), cursor, 'working', true)
    await montar()
    const sel = document.getSelection()!
    sel.selectAllChildren(caixa().querySelector('[data-msg-text]')!)
    finish()
    await esperar()
    expect(chaves()).toHaveLength(4)
    act(() => useStore.setState({ chat: { s1: conversa(4) } }))
    expect(chaves()).toHaveLength(4)
    sel.removeAllRanges()
    fireEvent(document, new Event('selectionchange'))
    await esperar()
    expect(chaves()).toEqual(['s:p100000', 'p100030'])
  })

  it('a releitura aguarda a seleção antes de substituir a chave ao vivo', async () => {
    preparar(conversa(4).map((x, i) => ({ ...x, key: 'l' + i })), cursor, 'working', true)
    const events = Array.from({ length: 4 }, (_, i) => ({
      ...evFala(10 + i), message: { role: 'assistant', content: [{ type: 'text', text: 'fala ' + (TOPO + 10 * i) }] },
    }))
    vi.mocked(globalThis.fetch).mockImplementation(async url =>
      json(String(url).includes('/history') ? { events, before: 0, atStart: true } : []))
    await montar()
    const sel = document.getSelection()!
    sel.selectAllChildren(caixa().querySelector('[data-msg-text]')!)
    act(() => useStore.getState().applyWsMessage({
      type: 'session_status', localId: 's1', engineSessionId: 'c', status: 'idle',
    }))
    await esperar()
    expect(historyCalls()).toHaveLength(0)
    expect(sel.toString()).toContain('fala')
    sel.removeAllRanges()
    fireEvent(document, new Event('selectionchange'))
    await esperar()
    expect(historyCalls()).toHaveLength(1)
    expect(chaves()).toEqual(['s:p10', 'p13'])
  })

  it('fechar a ferramenta herdada não fecha a sequência que estou lendo', async () => {
    preparar([acao(1), ...conversa(3)], cursor, 'working', true)
    useStore.getState().setFold('s1', 'p1:tool', true)
    await montar()
    finish()
    await esperar()
    expect(chaves()).toContain('p1')
    act(() => useStore.getState().setFold('s1', 'p1:tool', false))
    expect(chaves()).toContain('p1')
    expect(screen.getByRole('button', { name: /3 passos/ }).getAttribute('aria-expanded')).toBe('true')
  })

  it('o cabeçalho mantém foco e limpa as dobras herdadas, abrir 500 não monta todos', async () => {
    preparar([acao(1), ...conversa(500)], cursor, 'idle', true)
    useStore.setState({ folds: { s1: { 'p1:group': true, 'p1:tool': true, 'p100000:thinking': true, 'outra:tool': true } } })
    await montar()
    await rolar(0)
    const button = screen.getByRole('button', { name: /500 passos/ })
    expect(button.getAttribute('aria-expanded')).toBe('true')
    button.focus()
    fireEvent.click(button)
    await esperar()
    expect(useStore.getState().folds.s1).toEqual({ 'outra:tool': true })
    expect(document.activeElement).toBe(button)
    fireEvent.click(button)
    await esperar()
    expect(document.activeElement).toBe(button)
    expect(chaves().length).toBeLessThan(60)
    expect(chaves()).toContain('p1')
    await rolar(12000)
    expect(chaves()).not.toContain('p1')
    await rolar(0)
    expect(chaves()).toContain('p1')
    expect(screen.getByRole('button', { name: /500 passos/ }).getAttribute('aria-expanded')).toBe('true')
  })

  it('páginas de 200 textos que só aumentam a dobra param no teto e oferecem o botão', async () => {
    preparar(conversa(100), undefined, 'idle', true)
    vi.mocked(globalThis.fetch).mockImplementation(async url => {
      if (!String(url).includes('/history')) return json([])
      const before = Number(new URL(String(url), 'http://x').searchParams.get('before')) - 200
      return json({ events: Array.from({ length: 200 }, (_, i) => evFala(before + i)), before, atStart: false })
    })
    await montar()
    await esperar()
    expect(historyCalls()).toHaveLength(5)
    expect(screen.getByTestId('chat-load-older')).toBeTruthy()
    expect(screen.getByText('1099 passos')).toBeTruthy()
  })
})

it.each([true,false])('restaura a âncora apenas entre abas do mesmo projeto (%s)',async same=>{
  const scroll=await import('../chat/scrollTarget')
  const spy=vi.spyOn(scroll,'settleScroll').mockImplementation(()=>()=>{})
  const anchor=vi.spyOn(scroll,'anchor').mockReturnValue({key:'p100100',offset:4})
  const cursor={before:TOPO,atStart:true,conv:'c'}
  preparar(conversa(100),cursor)
  useStore.setState(s=>({historyCursor:{s1:cursor,s2:cursor},sessions:{s1:{...sess,tabId:'um'},s2:{...sess,localId:'s2',tabId:'dois',projectId:same?1:2}},
    projects:[...s.projects,{...s.projects[0],id:2,name:'Beta'}],historyLoadedFor:{s1:'c',s2:'c'},chat:{...s.chat,s2:conversa(100)}}))
  await montar()
  act(()=>lista.avisaFim!(false))
  act(()=>useStore.getState().openSession('s2'))
  await esperar()
  expect(anchor.mock.calls.length).toBe(same?1:0)
  spy.mockClear()
  act(()=>useStore.getState().openSession('s1'))
  await esperar()
  expect(spy.mock.calls.length).toBe(same?1:0)
  if(same)expect(spy.mock.calls[0][1]).toMatchObject({key:'p100100',offset:4})
})
