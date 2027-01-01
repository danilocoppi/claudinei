import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { VirtuosoMockContext } from 'react-virtuoso'
import i18n from '../i18n'
import { MessageBlock } from '../components/MessageBlock'
import { ActionGroup } from '../components/ActionGroup'
import { ChatView } from '../components/ChatView'
import { SideColumn } from '../components/SideColumn'
import { useSideStore } from '../branch/sideStore'
import { WsContext } from '../wsContext'
import { useStore, type HistoryCursor } from '../store'
import { DEFAULT_APPEARANCE } from '../appearance'
import { paintFindMatches } from '../chat/findHighlight'
import { readChatSelection } from '../chat/selection'
import { fullLabel } from '../chat/times'
import type { ChatItem, ClaudeEvent, EngineMeta, SessionInfo } from '../types'

/** Hora local do aparelho: os testes valem em qualquer fuso. */
const em = (dia: number, h: number, m = 0, s = 0) => new Date(2026, 11, dia, h, m, s).getTime()
const T = em(22, 14, 32, 5)
const COMPLETA = fullLabel(T, 'pt-BR')

const CLAUDE: EngineMeta = {
  id: 'claude', label: 'Claude Code', icon: 'claude', models: [''], efforts: ['auto'],
  permissions: ['default'], slashSource: 'protocol', slashCommands: [],
}
const sess: SessionInfo = { localId: 's1', projectId: 1, status: 'idle', engineSessionId: 'c', updatedAt: 'x', engine: 'claude' }
const ws = { send: () => {} } as never
/** Como o banco grava o fim do turno: UTC, em segundos inteiros. */
const carimbo = (at: number) => new Date(at).toISOString().slice(0, 19).replace('T', ' ')
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

function preparar(items: ChatItem[] = [], status: SessionInfo['status'] = 'idle', cursor: HistoryCursor | null = { before: 0, atStart: true, conv: 'c' }) {
  useStore.setState({
    projects: [{ id: 1, name: 'Alpha', path: '/a', color: '#fff', icon: '📁' }],
    groups: [], sectors: [], schedules: [], sessions: { s1: { ...sess, status } },
    chat: { s1: items }, unread: {}, streaming: {}, historyLoadedFor: { s1: 'c' },
    historyCursor: cursor ? { s1: cursor } : {}, folds: {}, orphanResults: {}, find: null,
    view: 'chat', activeLocalId: 's1', engines: [CLAUDE], appearance: DEFAULT_APPEARANCE,
    me: { setupRequired: false, id: 1, username: 'u', isAdmin: true },
  })
}

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json([]))
  preparar()
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); void i18n.changeLanguage('pt-BR') })

const bloco = (item: ChatItem, took?: number) => render(
  <WsContext.Provider value={ws}><MessageBlock item={item} currentLocalId="s1" took={took} /></WsContext.Provider>,
)
const hora = () => document.querySelector<HTMLButtonElement>('.msg-time')

describe('a hora escrita na mensagem', () => {
  const escritas: ChatItem[] = [
    { kind: 'user_text', text: 'faz' },
    { kind: 'user_text', text: '# skill', fromEngine: true },
    { kind: 'task_message', from: 'Outro', text: 'faz' },
    { kind: 'scheduled_message', name: 'Diário', run: 3, text: 'faz' },
    { kind: 'claudinei_message', reason: 'restart', text: 'x' },
    { kind: 'claudinei_message', reason: 'goal_start', text: 'x', criterion: 'verde' },
    { kind: 'claudinei_message', reason: 'handoff', text: 'corpo', engineLabel: 'Codex', messages: 2, tokens: 10, turnKey: 'k', request: 'segue' },
    { kind: 'claudinei_message', reason: 'handoff', text: 'corpo', engineLabel: 'Codex', messages: 2, tokens: 10, turnKey: 'k' },
    { kind: 'assistant_text', text: 'feito' },
    { kind: 'assistant_text', text: 'API Error: 529', isApiError: true },
  ]
  const nome = (it: ChatItem) => `${it.kind}${'reason' in it ? `/${it.reason}` : ''}`

  it('bolhas, resposta e erro de API: uma hora só, com a data completa no título', () => {
    for (const it of escritas) {
      const { unmount } = bloco({ ...it, at: T })
      expect(document.querySelectorAll('.msg-time'), nome(it)).toHaveLength(1)
      const b = hora()!
      expect(b.textContent, nome(it)).toBe('14:32')
      expect(b.type).toBe('button')
      expect(b.title).toBe(COMPLETA)
      expect(b.getAttribute('aria-label')).toBe(`14:32 · ${COMPLETA}`)
      expect(b.tabIndex, 'fora da ordem do Tab').toBe(-1)
      unmount()
    }
  })

  it('sem hora conhecida, nenhum elemento', () => {
    for (const it of escritas) {
      const { container, unmount } = bloco(it, 9 * 60_000)
      expect(hora(), nome(it)).toBeNull()
      expect(container.textContent).not.toMatch(/levou/)
      unmount()
    }
  })

  it('hora impossível (linha ruim, servidor antigo): nenhum elemento, e a mensagem aparece', () => {
    for (const at of [NaN, 1e300]) {
      for (const it of escritas) {
        const { unmount } = bloco({ ...it, at }, 9 * 60_000)
        expect(hora(), nome(it)).toBeNull()
        unmount()
      }
      const { container, unmount } = bloco({ kind: 'system_note', text: 'fim', at })
      expect(container.firstElementChild!.hasAttribute('title')).toBe(false)
      expect(container.textContent).toContain('fim')
      unmount()
    }
  })

  it('embaixo da bolha, e no começo da linha do Encaminhar na resposta', () => {
    const { container, unmount } = bloco({ kind: 'user_text', text: 'faz', at: T })
    expect(container.querySelector('.msg-bubble')!.nextElementSibling!.firstElementChild).toBe(hora())
    unmount()
    bloco({ kind: 'assistant_text', text: 'feito', at: T })
    expect(document.querySelector('.msg-foot')!.firstElementChild).toBe(hora())
  })

  it('a duração sai ao lado da hora; o nome lido começa pelo que está escrito, fechada ou aberta', () => {
    bloco({ kind: 'assistant_text', text: 'feito', at: T }, 9 * 60_000)
    expect(hora()!.textContent).toBe('14:32 · levou 9 min')
    expect(hora()!.getAttribute('aria-label')).toBe(`14:32 · levou 9 min · ${COMPLETA}`)
    fireEvent.click(hora()!)
    expect(hora()!.getAttribute('aria-label')).toBe(`${COMPLETA} · levou 9 min`)
    expect(hora()!.getAttribute('aria-label')).toBe(hora()!.textContent)
  })

  it('o clique alterna entre a hora e a data completa', () => {
    bloco({ kind: 'assistant_text', text: 'feito', at: T }, 45_000)
    fireEvent.click(hora()!)
    expect(hora()!.textContent).toBe(`${COMPLETA} · levou 45 s`)
    fireEvent.click(hora()!)
    expect(hora()!.textContent).toBe('14:32 · levou 45 s')
  })

  it('acompanha a troca de língua', async () => {
    bloco({ kind: 'assistant_text', text: 'feito', at: T }, 45_000)
    await act(async () => { await i18n.changeLanguage('en') })
    expect(hora()!.textContent).toBe('2:32 PM · took 45 s')
    await act(async () => { await i18n.changeLanguage('es') })
    expect(hora()!.textContent).toBe('14:32 · tardó 45 s')
  })
})

describe('a hora só ao passar o mouse', () => {
  it('ferramenta, raciocínio, aviso, comando e saída: no título do invólucro, sem texto', () => {
    const itens: ChatItem[] = [
      { kind: 'tool_call', id: 't1', name: 'Bash', input: { command: 'ls' }, result: 'ok' }, { kind: 'thinking', text: 'hum' },
      { kind: 'system_note', text: 'fim' }, { kind: 'local_command', command: '/x' }, { kind: 'command_output', text: 'saída' },
    ]
    for (const it of itens) {
      const comHora = bloco({ ...it, at: T })
      expect((comHora.container.firstElementChild as HTMLElement).title, it.kind).toBe(COMPLETA)
      expect(hora(), it.kind).toBeNull()
      comHora.unmount()
      const semHora = bloco(it)
      expect(semHora.container.firstElementChild!.hasAttribute('title'), it.kind).toBe(false)
      semHora.unmount()
    }
  })

  it('instrução interna recolhida não mostra hora; aberta, mostra', () => {
    const { container } = bloco({ kind: 'user_text', text: 'regras', fromEngine: true, instruction: true, at: T })
    expect(hora()).toBeNull()
    expect(container.firstElementChild!.hasAttribute('title')).toBe(false)
    fireEvent.click(container.querySelector('.msg-expand')!)
    expect(hora()!.textContent).toBe('14:32')
  })

  it('dentro do grupo de ações, cada ação tem a sua no título', () => {
    const items = [1, 2, 3].map((n) => ({ index: n, item: { kind: 'tool_call', id: `t${n}`, name: 'Bash', input: {}, result: 'ok', key: `p${n}`, at: T } as ChatItem }))
    const { container } = render(<ActionGroup items={items} currentLocalId="s1" />)
    fireEvent.click(container.querySelector('.chat-activity__toggle')!)
    expect(container.querySelectorAll(`.action-group__body > [title="${COMPLETA}"]`)).toHaveLength(3)
  })
})

describe('na conversa', () => {
  const esperar = (ms = 200) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
  async function montar(altura = 4000) {
    render(
      <VirtuosoMockContext.Provider value={{ viewportHeight: altura, itemHeight: 60 }}>
        <WsContext.Provider value={ws}><ChatView /></WsContext.Provider>
      </VirtuosoMockContext.Provider>,
    )
    await esperar()
  }
  const linhas = () => [...document.querySelectorAll<HTMLElement>('.chat-day')]
    .map((d) => [d.closest<HTMLElement>('.chat-entry')!.dataset.key, d.textContent])
  const horas = () => [...document.querySelectorAll('.msg-time')].map((b) => b.textContent)
  const pedido = (pos: number, at: number): ChatItem => ({ kind: 'user_text', text: `pedido ${pos}`, key: `p${pos}`, at })
  const fala = (pos: number, at: number): ChatItem => ({ kind: 'assistant_text', text: `fala ${pos}`, key: `p${pos}`, at })
  const acao = (pos: number, at: number): ChatItem => ({ kind: 'tool_call', id: `t${pos}`, name: 'Bash', input: {}, result: 'ok', key: `p${pos}`, at })

  it('a linha de dia sai antes da mensagem, e a do grupo que atravessa a meia-noite antes do nó seguinte', async () => {
    preparar([
      pedido(10, em(18, 23, 50)), acao(20, em(18, 23, 55)), acao(30, em(18, 23, 58)), acao(40, em(19, 0, 3)),
      fala(50, em(19, 0, 5)), pedido(60, em(19, 10)),
    ])
    await montar()
    expect(linhas()).toEqual([['p10', 'sexta-feira, 18 de dezembro'], ['p50', 'sábado, 19 de dezembro']].map(([k, d]) => [k, expect.stringContaining(d)]))
    const entrada = document.querySelector('.chat-entry[data-key="p50"]')!
    expect(entrada.querySelector('.chat-day')!.compareDocumentPosition(entrada.querySelector('[data-msg-text]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('"levou" só com o turno encerrado, uma vez, na última parte', async () => {
    const items = [pedido(10, em(22, 9)), fala(20, em(22, 9, 1)), fala(30, em(22, 9, 9))]
    preparar(items, 'working')
    await montar()
    expect(horas()).toEqual(['09:00', '09:01', '09:09'])
    act(() => { useStore.setState((s) => ({ sessions: { s1: { ...s.sessions.s1, status: 'idle' } } })) })
    await esperar()
    expect(horas()).toEqual(['09:00', '09:01', '09:09 · levou 9 min'])
  })

  it('a mensagem ao vivo confirmada pelo histórico: um item só, e a hora passa a ser a do histórico', async () => {
    const ev = (kind: 'user' | 'assistant', pos: number, text: string, at: number): ClaudeEvent =>
      ({ kind, pos, at, message: { role: kind, content: [{ type: 'text', text }] }, raw: {} })
    preparar([])
    await montar()
    vi.spyOn(Date, 'now').mockReturnValue(em(22, 14, 32, 59))
    act(() => { useStore.getState().addLocalUserText('s1', 'mandei agora') })
    await esperar()
    expect(horas()).toEqual(['14:32'])
    act(() => { useStore.getState().setHistoryTail('s1', { events: [ev('user', 10, 'mandei agora', em(22, 14, 33, 0)), ev('assistant', 20, 'ok', em(22, 14, 33, 30))], before: 10, atStart: true }, 'c') })
    await esperar()
    expect(screen.getAllByText('mandei agora')).toHaveLength(1)
    expect(horas()).toEqual(['14:33', '14:33 · levou 30 s'])
    expect(linhas()).toHaveLength(1)
  })

  it('página antiga do mesmo dia: a primeira da tela não ganha nem perde linha, e a tela fica nos mesmos itens', async () => {
    const TOPO = 100_000
    const tela = Array.from({ length: 100 }, (_, i) => fala(TOPO + i * 10, em(18, 12) + i * 1000))
    preparar(tela, 'idle', { before: TOPO, atStart: false, conv: 'c' })
    // Esta geometria pressupõe uma linha para cada texto.
    useStore.setState({ appearance: { ...DEFAULT_APPEARANCE, collapseSteps: false } })
    const antiga = (at: number) => ({ before: 1000, atStart: true, events: Array.from({ length: 30 }, (_, i): ClaudeEvent => (
      { kind: 'assistant', pos: 1000 + i * 10, at: at + i * 1000, message: { role: 'assistant', content: [{ type: 'text', text: `antiga ${i}` }] }, raw: {} })) })
    vi.mocked(globalThis.fetch).mockImplementation(async (url) => json(String(url).includes('/history') ? antiga(em(18, 9)) : []))
    await montar(600)
    const el = screen.getByTestId('chat-scroll')
    for (const [k, v] of Object.entries({ scrollTop: 0, scrollHeight: 6000, clientHeight: 600 })) {
      Object.defineProperty(el, k, { value: v, configurable: true, writable: true })
    }
    fireEvent.scroll(el)
    // Antes de a página chegar: não se sabe se o dia muda na primeira da tela, e ela fica sem linha.
    await act(async () => {})
    expect(linhas()).toEqual([])
    const antes = [...document.querySelectorAll<HTMLElement>('.chat-entry')].map((e) => e.dataset.key)
    await esperar(600)
    expect(useStore.getState().chat.s1).toHaveLength(130)
    expect(document.querySelector(`.chat-entry[data-key="p${TOPO}"] .chat-day`)).toBeNull()
    const depois = [...document.querySelectorAll<HTMLElement>('.chat-entry')].map((e) => e.dataset.key)
    expect(depois).toEqual(expect.arrayContaining(antes))
    expect(depois.at(-1)).toBe(antes.at(-1))
  })

  it('a primeira mensagem só tem a linha quando nada mais antigo falta carregar', async () => {
    const ev = (pos: number, at: number): ClaudeEvent => ({ kind: 'user', pos, at, message: { role: 'user', content: `pedido ${pos}` }, raw: {} })
    const st = useStore.getState
    const dia19 = expect.stringContaining('19 de dezembro')
    const dia21 = expect.stringContaining('21 de dezembro')
    // Conversa nova, sem cursor: o que há é só o que nasceu na tela.
    preparar([], 'idle', null)
    await montar()
    vi.spyOn(Date, 'now').mockReturnValue(em(21, 9))
    act(() => { st().addLocalUserText('s1', 'pedido 500') })
    await esperar()
    expect(st().historyCursor.s1).toBeUndefined()
    expect(linhas()).toEqual([[expect.stringMatching(/^l/), dia21]])
    // A releitura diz que há histórico acima: a linha espera.
    act(() => { st().setHistoryTail('s1', { events: [ev(500, em(21, 9))], before: 500, atStart: false }, 'c') })
    await esperar()
    expect(linhas()).toEqual([])
    // Página do mesmo dia, e ainda há mais acima: ninguém ganha.
    act(() => { st().prependHistory('s1', { events: [ev(400, em(21, 8))], before: 400, atStart: false }, 500) })
    await esperar()
    expect(linhas()).toEqual([])
    // Página de outro dia: a troca aparece; a nova primeira espera.
    act(() => { st().prependHistory('s1', { events: [ev(300, em(19, 8))], before: 300, atStart: false }, 400) })
    await esperar()
    expect(linhas()).toEqual([['p400', dia21]])
    // O começo da conversa: a primeira ganha a dela.
    act(() => { st().prependHistory('s1', { events: [ev(200, em(19, 7))], before: 200, atStart: true }, 300) })
    await esperar()
    expect(linhas()).toEqual([['p200', dia19], ['p400', dia21]])
  })

  it('motor sem páginas entrega a conversa inteira: a primeira tem a linha', async () => {
    preparar([], 'idle', null)
    await montar()
    // O que o `readPage` do servidor devolve quando o motor não lê por posição (OpenCode).
    act(() => { useStore.getState().setHistoryTail('s1', { events: [{ kind: 'user', pos: 0, at: em(19, 8), message: { role: 'user', content: 'oi' }, raw: {} }], before: 0, atStart: true }, 'c') })
    await esperar()
    expect(linhas()).toEqual([['p0', expect.stringContaining('19 de dezembro')]])
  })

  it('turno aberto pelo aviso de uma tarefa: a resposta anterior guarda a duração, e a nova espera a releitura', async () => {
    const st = useStore.getState
    const texto = (kind: 'user' | 'assistant', pos: number, text: string, at: number): ClaudeEvent => ({ kind, pos, at, message: { role: kind, content: [{ type: 'text', text }] }, raw: {} })
    const historico = [
      texto('user', 10, 'compila', em(22, 9)), texto('assistant', 20, 'disparei', em(22, 9, 9)),
      texto('user', 30, '<task-notification><summary>terminou</summary></task-notification>', em(22, 10, 30)), texto('assistant', 40, 'compilou', em(22, 10, 31)),
    ]
    const status = (s: SessionInfo['status'], fim: number) => act(() => { useStore.setState((x) => ({ sessions: { s1: { ...x.sessions.s1, status: s, turnEndedAt: carimbo(fim) } } })) })
    const aoVivo = (event: ClaudeEvent) => act(() => { st().applyWsMessage({ type: 'session_event', localId: 's1', event }) })
    const relida = (n: number) => act(() => { st().setHistoryTail('s1', { events: historico.slice(0, n), before: 10, atStart: true }, 'c') })
    preparar([])
    relida(2)
    await montar()
    expect(horas()).toEqual(['09:00', '09:09 · levou 9 min'])
    status('working', em(22, 9, 9))
    aoVivo({ kind: 'system', subtype: 'task_notification', at: em(22, 10, 30), raw: { subtype: 'task_notification', task_id: 'b1', status: 'completed', summary: 'terminou' } })
    aoVivo({ ...historico[3], pos: undefined } as ClaudeEvent)
    await esperar()
    expect(screen.getAllByText(/terminou/)).toHaveLength(1)
    expect(horas()).toEqual(['09:00', '09:09 · levou 9 min', '10:31'])
    status('idle', em(22, 10, 31))
    await esperar()
    expect(horas()).toEqual(['09:00', '09:09 · levou 9 min', '10:31'])
    relida(4)
    await esperar()
    expect(screen.getAllByText(/terminou/)).toHaveLength(1)
    expect(horas()).toEqual(['09:00', '09:09 · levou 9 min', '10:31 · levou 1 min'])
  })

  it('página recarregada no meio do turno: nem mensagem nem aviso dão duração à parte que já saiu, até ele acabar', async () => {
    const st = useStore.getState
    const texto = (kind: 'user' | 'assistant', pos: number, text: string, at: number): ClaudeEvent => ({ kind, pos, at, message: { role: kind, content: [{ type: 'text', text }] }, raw: {} })
    const status = (s: SessionInfo['status'], fim: number) => act(() => { useStore.setState((x) => ({ sessions: { s1: { ...x.sessions.s1, status: s, turnEndedAt: carimbo(fim) } } })) })
    const historico = [
      texto('user', 10, 'antes', em(22, 8)), texto('assistant', 20, 'pronto', em(22, 8, 5)),
      texto('user', 30, 'testa', em(22, 9)), texto('assistant', 40, 'vou rodar', em(22, 9, 0, 4)),
      texto('user', 50, 'e mais isto', em(22, 9, 2)),
      texto('user', 60, '<task-notification><summary>terminou</summary></task-notification>', em(22, 9, 3)), texto('assistant', 70, 'feito', em(22, 9, 7)),
    ]
    const relida = (n: number) => act(() => { st().setHistoryTail('s1', { events: historico.slice(0, n), before: 10, atStart: true }, 'c') })
    preparar([])
    status('working', em(22, 8, 5))
    relida(4)
    await montar()
    const parcial = ['08:00', '08:05 · levou 5 min', '09:00', '09:00']
    expect(horas()).toEqual(parcial)
    vi.spyOn(Date, 'now').mockReturnValue(em(22, 9, 2))
    act(() => { st().addLocalUserText('s1', 'e mais isto') })
    await esperar()
    expect(horas()).toEqual([...parcial, '09:02'])
    act(() => { st().applyWsMessage({ type: 'session_event', localId: 's1', event: { kind: 'system', subtype: 'task_notification', at: em(22, 9, 3), raw: { summary: 'terminou' } } }) })
    relida(6)
    await esperar()
    expect(horas()).toEqual([...parcial, '09:02'])
    status('idle', em(22, 9, 7))
    relida(7)
    await esperar()
    const acabado = ['08:00', '08:05 · levou 5 min', '09:00', '09:00 · levou 4 s', '09:02', '09:07 · levou 4 min']
    expect(horas()).toEqual(acabado)
    // O turno seguinte não apaga nada.
    status('working', em(22, 9, 7))
    await esperar()
    expect(horas()).toEqual(acabado)
  })

  it('"Iniciar sessão" numa conversa que já existe (sem carimbo): o primeiro turno não apaga as durações antigas', async () => {
    const antigas = ['09:00', '09:02 · levou 2 min', '10:00', '10:05 · levou 5 min']
    for (const turnEndedAt of [undefined, null, 'ilegível']) {
      preparar([pedido(10, em(22, 9)), fala(20, em(22, 9, 2)), pedido(30, em(22, 10)), fala(40, em(22, 10, 5))])
      await montar()
      expect(horas(), String(turnEndedAt)).toEqual(antigas)
      vi.spyOn(Date, 'now').mockReturnValue(em(22, 11))
      act(() => {
        useStore.getState().addLocalUserText('s1', 'continua')
        useStore.setState((s) => ({ sessions: { s1: { ...s.sessions.s1, status: 'working', turnEndedAt } } }))
      })
      await esperar()
      expect(horas(), String(turnEndedAt)).toEqual([...antigas, '11:00'])
      vi.mocked(Date.now).mockRestore()
      cleanup()
    }
  })

  it('mensagens sem hora (servidor antigo): a conversa aparece como antes', async () => {
    preparar([{ kind: 'user_text', text: 'oi', key: 'p1' }, { kind: 'assistant_text', text: 'olá', key: 'p2' }])
    await montar()
    expect(screen.getByText('olá')).toBeTruthy()
    expect(linhas()).toEqual([])
    expect(horas()).toEqual([])
  })

  it('a lateral mostra a hora, sem linha de dia nem duração', () => {
    const side = { id: 'x', projectId: 1, engine: 'claude', status: 'idle', mode: 'native', cutAt: null, files: 'no_edit_tools', question: null, openedAt: '2026-12-22T12:00:00Z' }
    useSideStore.setState({ sides: { '1:claude': { info: side as never, items: [pedido(1, em(21, 9)), fala(2, em(22, 9, 5))] } }, replaceAsk: null, appendRequest: null, readAt: {} })
    render(<WsContext.Provider value={ws}><SideColumn projectId={1} engine="claude" localId="s1" /></WsContext.Provider>)
    expect(horas()).toEqual(['09:00', '09:05'])
    expect(linhas()).toEqual([])
  })
})

describe('a hora fica fora da busca, da seleção e da cópia', () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'styles.css'), 'utf8')
  const regras = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, seletor, corpo]) => ({ seletor: seletor.trim(), corpo }))
  const conversa = () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <div class="chat-entry" data-key="p1"><div class="chat-day">Hoje, 14 de dezembro</div>
        <div data-msg-text><p id="a">são 14 itens</p></div><button class="msg-time">14:14 · levou 14 min</button></div>
      <div class="chat-entry" data-key="p2"><div data-msg-text><p id="b">e mais 14</p></div><button class="msg-time">14:15</button></div>`
    document.body.append(root)
    return root
  }
  afterEach(() => { window.getSelection()?.removeAllRanges(); document.body.innerHTML = '' })

  it('buscar "14" pinta só o texto das mensagens', () => {
    const pintados: string[] = []
    vi.stubGlobal('CSS', { highlights: { set: (_n: string, h: { r: Range[] }) => { pintados.push(...h.r.map((r) => r.startContainer.nodeValue!)) }, delete: () => {} } })
    vi.stubGlobal('Highlight', class { r: Range[]; constructor(...r: Range[]) { this.r = r } })
    expect(paintFindMatches(conversa(), '14')).toBe(2)
    expect(pintados).toEqual(['são 14 itens', 'e mais 14'])
  })

  // O navegador tira da seleção (e da cópia) o que tem `user-select: none`; o jsdom não faz isso.
  it('a hora e a linha de dia não são selecionáveis', () => {
    for (const classe of ['.msg-time', '.chat-day']) {
      const corpo = regras.filter((r) => r.seletor === classe).map((r) => r.corpo).join('')
      expect(corpo, classe).toMatch(/(^|[;\s])user-select:\s*none/)
      expect(corpo, classe).toMatch(/-webkit-user-select:\s*none/)
    }
  })

  // Mesma especificidade: vale a última do arquivo, e a do toque tem de ser ela.
  it('no pé da resposta, a hora cresce para 40 px no toque, e o contador de marcas fica na altura dele, no meio dela', () => {
    const doPe = (classe: string, regra: RegExp) => regras.filter((r) => r.seletor.split(',').some((s) => s.trim() === `.msg-foot > ${classe}`))
      .flatMap((r) => regra.exec(r.corpo)?.[1] ?? [])
    const alturas = doPe('.msg-time', /min-height:\s*([\d.]+)px/).map(Number)
    expect(alturas).toEqual([28, 40])
    expect(doPe('.msg-marks', /((?:min-)?height|align-self):/)).toEqual([])
    const pill = regras.find((r) => r.seletor === '.msg-marks')!.corpo
    const medida = (regra: RegExp) => Number(regra.exec(pill)![1])
    const altura = medida(/line-height:\s*(\d+)px/) + 2 * medida(/padding:\s*(\d+)px/) + 2 // borda do `ghost`
    // Margem fixa, e não `align-self`: com a data completa em duas linhas, ele segue na primeira.
    const margens = doPe('.msg-marks', /margin-block:\s*([\d.]+)px/).map(Number)
    expect(margens.map((m, i) => alturas[i] - 2 * m)).toEqual([altura, altura])
  })

  it('nada na hora nem na linha de dia anima', () => {
    const minhas = regras.filter((r) => /\.(msg-time|chat-day)\b/.test(r.seletor))
    expect(minhas.length).toBeGreaterThan(0)
    for (const r of minhas) expect(r.corpo, r.seletor).not.toMatch(/animation|transition:(?!\s*none)|backdrop-filter/)
  })

  it('triplo clique no último parágrafo, com a hora e a linha de dia no caminho, conta como uma mensagem só', () => {
    const root = conversa()
    root.querySelector('[data-key="p2"]')!.insertAdjacentHTML('afterbegin', '<div class="chat-day">Ontem</div>')
    const range = document.createRange()
    range.setStart(root.querySelector('#a')!.firstChild!, 0)
    range.setEnd(root.querySelector('#b')!, 0)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    const r = readChatSelection(root, sel)!
    expect(r.single).toBe(true)
    expect(r.entryKeys).toEqual(['p1'])
    expect(r.suffix).toBe('')
  })
})

it('passos concluídos conservam o levou quando o relógio e a classificação têm fronteiras diferentes', async () => {
  preparar([{ kind: 'user_text', key: 'p0', text: 'oi', at: T },
    { kind: 'thinking', key: 'p1', text: 'x', at: T + 1000 },
    { kind: 'assistant_text', key: 'p2', text: 'antes', at: T + 2000 },
    { kind: 'local_command', command: '/compact', key: 'p3', at: T + 3000 },
    { kind: 'assistant_text', key: 'p4', text: 'fim', at: T + 8000 }])
  render(<VirtuosoMockContext.Provider value={{ viewportHeight: 600, itemHeight: 50 }}><ChatView /></VirtuosoMockContext.Provider>)
  const header = await screen.findByRole('button', { name: /2 passos · 2 s/ })
  expect(header.closest('.chat-entry')?.textContent).toContain('levou 2 s')
  expect(screen.getByText(/levou 5 s/)).toBeTruthy()
})
