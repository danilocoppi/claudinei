import { extraId, chatKey, useChatKey } from '../tabScope'
import { paneArg, usePane } from '../pane'
import { useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { progressKey, useStore } from '../store'
import { useSideStore } from '../branch/sideStore'
import { openBrowserTab, type BrowserApiError } from './api'
import { clearBrowserFailure, setBrowserFailure, setBrowserTab, useBrowserStore } from './browserStore'
import * as model from './columnModel'
import { held } from './leaving'
import type { Avail, ColumnState, View } from './columnModel'

/**
 * O estado da coluna da direita do chat. O `open` é o `progressOpen` de sempre
 * do `useStore` (com o `claudinei:progressOpen`), lido e escrito por lá e não
 * repetido aqui; o resto do `ColumnState` vai em `claudinei:column`, e as
 * larguras por vista em `claudinei:columnWidths`.
 *
 * As ações que olham a vista à mostra (trocar, o agente abrir) partem da vista
 * efetiva do terminal ativo: uma Lateral ou um Navegador guardados que não
 * existem nele contam como Acompanhamento. A marca das abas (`marked` do
 * modelo) é de cada terminal: as ações leem e gravam a do terminal ativo.
 *
 * Onde a coluna cobre a conversa (celular ou área estreita), ela só aparece para
 * o terminal em que alguém a pediu (`front`). Recarregar, trocar de terminal ou
 * estreitar a janela mostra a conversa; alargando, a coluna volta ao lado dela.
 *
 * Com a tela dividida, a segunda conversa tem a coluna dela (`secondColumn`): aberta ou
 * não (`besideColumn`), vista, tela cheia e medida próprias, que não persistem. As
 * marcas são do terminal e as larguras, da vista: valem nos dois lados.
 */

const COLUMN_KEY = 'claudinei:column'
const WIDTHS_KEY = 'claudinei:columnWidths'
const VIEWS: readonly View[] = ['progress', 'side', 'browser']
const isView = (v: unknown): v is View => typeof v === 'string' && (VIEWS as readonly string[]).includes(v)

/** O `ColumnState` sem o `open` e com a marca por terminal (`progressKey` → vistas marcadas). */
interface Persisted extends Omit<ColumnState, 'open' | 'marked'> {
  marks: Record<string, View[]>
}
export type Widths = Partial<Record<View, number>>

interface ColumnStore extends Persisted {
  widths: Widths
  /** A largura do `.chat-layout` e se a tela é de celular, medidas pela `RightColumn`. Não persistem. */
  area: number
  phone: boolean
  /** O terminal (`progressKey`) em que a coluna foi pedida por cima da conversa. */
  front: string | null
  toggleView(v: View): void
  selectView(v: View): void
  closeColumn(): void
  toggleFullscreen(): void
  setWidth(v: View, px: number): void
  sideBorn(): void
  sideGone(): void
  agentOpened(): void
  /** Tira a marca da vista no terminal (a aba dela fechou). */
  unmark(key: string, v: View): void
}

function readPersisted(): Persisted {
  const base: Persisted = { view: 'progress', previous: null, fullscreen: false, marks: {} }
  try {
    const raw = JSON.parse(localStorage.getItem(COLUMN_KEY) ?? 'null') as Partial<Persisted> | null
    if (!raw || typeof raw !== 'object') return base
    return {
      view: isView(raw.view) ? raw.view : base.view,
      previous: raw.previous === 'closed' || isView(raw.previous) ? raw.previous : null,
      fullscreen: raw.fullscreen === true,
      marks: readMarks(raw.marks),
    }
  } catch {
    return base
  }
}

/** A marca por terminal; o formato antigo (uma lista só, global) não vale para nenhum. */
function readMarks(raw: unknown): Record<string, View[]> {
  const out: Record<string, View[]> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [key, list] of Object.entries(raw as Record<string, unknown>)) {
    const views = Array.isArray(list) ? [...new Set(list.filter(isView))] : []
    if (views.length) out[key] = views
  }
  return out
}

function readWidths(): Widths {
  try {
    const raw = JSON.parse(localStorage.getItem(WIDTHS_KEY) ?? 'null') as Record<string, unknown> | null
    const out: Widths = {}
    if (raw && typeof raw === 'object') {
      for (const v of VIEWS) {
        const n = raw[v]
        if (typeof n === 'number' && Number.isFinite(n) && n > 0) out[v] = Math.round(n)
      }
    }
    return out
  } catch {
    return {}
  }
}

const save = (key: string, value: unknown) => {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* só não persiste */ }
}

/** O que existe no terminal (projeto + motor) além do Acompanhamento. */
export function availFor(key: string): Avail {
  const b = useBrowserStore.getState()
  return { side: !!useSideStore.getState().sides[key], browser: !!b.tabs[key] || !!b.failed[key] }
}

const NO_MARKS: View[] = []
const NOTHING: Avail = { side: false, browser: false }

type Room = Pick<ColumnStore, 'area' | 'phone'>
const isOver = (c: Room, view: View): boolean => c.phone || model.covers(view, c.area)

/** A vista à mostra; por cima da conversa, só se a coluna foi pedida neste terminal. */
function shown(key: string | null, open: boolean, c: Room & Pick<ColumnStore, 'view' | 'front'>, avail: Avail): View | null {
  const view = model.effectiveView({ open, view: c.view, previous: null, fullscreen: false, marked: NO_MARKS }, avail)
  return view && isOver(c, view) && c.front !== key ? null : view
}

function withMarks(marks: Record<string, View[]>, key: string, views: View[]): Record<string, View[]> {
  if (views.length) return { ...marks, [key]: views }
  const { [key]: _gone, ...rest } = marks
  return rest
}

const keep = (next: Persisted) => save(COLUMN_KEY, next)
/** As marcas são do terminal, e não do lado: moram todas na coluna da principal. */
const marksOf = (key: string | null) => (key && useColumnStore.getState().marks[key]) || NO_MARKS
function setMarks(marks: Persisted['marks']): void {
  const { view, previous, fullscreen } = useColumnStore.getState()
  useColumnStore.setState({ marks })
  keep({ view, previous, fullscreen, marks })
}

/** A coluna de um lado: a da conversa principal ou a da segunda. */
function makeColumn(second: boolean) {
  const openKey = second ? 'besideColumn' as const : 'progressOpen' as const
  const isOpen = () => !!useStore.getState()[openKey]
  const holding = (go?: () => void) => held(go, second ? 1 : 0)

  /** O terminal do chat à vista neste lado, com a visão de chat. */
  function activeTerminal(): { projectId: number; engine: string; tabId?: string } | null {
    const s = useStore.getState(), id = second ? s.beside : s.activeLocalId
    if (s.authStatus !== 'ready' || s.view !== 'chat' || !id) return null
    const session = s.sessions[id]
    return session ? { projectId: session.projectId, engine: session.engine, tabId: extraId(session) } : null
  }

  function activeKey(): string | null {
    const t = activeTerminal()
    return t ? progressKey(t.projectId, t.engine, t.tabId) : null
  }

  /** O estado inteiro, com a coluna aberta ou não para quem olha e a marca do terminal `key` (por padrão, o ativo). */
  function columnState(key: string | null = activeKey()): ColumnState {
    const c = store.getState()
    return { open: !!shown(key, isOpen(), c, key ? availFor(key) : NOTHING), view: c.view, previous: c.previous, fullscreen: c.fullscreen, marked: marksOf(key) }
  }

  /** A medida nova. Quem estreitou a janela com a coluna ao lado da conversa fica com a conversa, ou com a anotação por terminar. */
  function setRoom(room: Partial<Room>): void {
    const c = store.getState(), next = { ...c, ...room }
    if (next.area === c.area && next.phone === c.phone) return
    const { view } = effective()
    const narrowed = c.area > 0 && !isOver(c, view) && isOver(next, view)
    store.setState({ area: next.area, phone: next.phone, ...(narrowed && { front: holding() ? activeKey() : null }) })
  }

  /** O estado com a vista guardada trocada pela que o terminal ativo mostra. */
  function effective(): ColumnState {
    const key = activeKey()
    const s = columnState(key)
    return { ...s, view: model.effectiveView({ ...s, open: true }, key ? availFor(key) : NOTHING) ?? s.view }
  }

  /**
   * Grava o estado novo; a marca vai para o terminal ativo. A vista Navegador que
   * sai de cena (coluna fechada, outra vista) leva junto o erro da última abertura:
   * a aba que só existia por ele some, e a próxima tentativa começa limpa.
   */
  function commit(next: ColumnState): void {
    const key = activeKey()
    const now = columnState(key)
    const was = key ? model.effectiveView(now, availFor(key)) : null
    // Aberta mas fora de vista (por cima da conversa, sem ter sido pedida aqui), só um pedido a muda.
    if ((next.open || now.open) && next.open !== isOpen()) {
      if (second) useStore.setState({ besideColumn: next.open })
      else useStore.getState().toggleProgress()
    }
    const c = store.getState()
    const front = next.open ? key : null
    if (front !== c.front) store.setState({ front })
    if (c.view !== next.view || c.previous !== next.previous || c.fullscreen !== next.fullscreen) {
      const shape = { view: next.view, previous: next.previous, fullscreen: next.fullscreen }
      store.setState(shape)
      if (!second) keep({ ...shape, marks: c.marks })
    }
    if (key && next.marked !== marksOf(key)) setMarks(withMarks(useColumnStore.getState().marks, key, next.marked))
    if (key && was === 'browser' && model.effectiveView(columnState(key), availFor(key)) !== 'browser') clearBrowserFailure(key)
  }

  /** O que a pessoa pediu à coluna. Deixar o Navegador com uma anotação por terminar espera a resposta dela. */
  function ask(step: () => ColumnState): void {
    const key = activeKey(), next = step()
    const stays = key && model.effectiveView(next, availFor(key)) === 'browser'
    if (stays || !holding(() => commit(step()))) commit(next)
  }

  const store = create<ColumnStore>(() => ({
    ...(second ? CLOSED : readPersisted()),
    widths: readWidths(),
    area: 0,
    phone: typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 768px)').matches,
    front: null,
    toggleView: (v) => ask(() => model.toggleView(effective(), v)),
    selectView: (v) => ask(() => model.selectView(columnState(), v)),
    closeColumn: () => ask(() => model.close(columnState())),
    toggleFullscreen: () => {
      const s = columnState()
      commit({ ...s, fullscreen: !s.fullscreen })
    },
    setWidth: (v, px) => {
      const widths = { ...store.getState().widths, [v]: Math.round(px) }
      store.setState({ widths })
      save(WIDTHS_KEY, widths)
    },
    // Nascida com uma anotação por terminar, a lateral só marca a aba dela.
    sideBorn: () => commit(model.sideBorn(effective(), holding())),
    // Sem a vista efetiva: a lateral já saiu do store, e a vista guardada ('side') é que diz para onde voltar.
    sideGone: () => commit(model.sideGone(columnState())),
    agentOpened: () => commit(model.agentOpened(effective(), isOver(store.getState(), 'browser'))),
    unmark: (key, v) => {
      const cur = marksOf(key)
      if (cur.includes(v)) setMarks(withMarks(useColumnStore.getState().marks, key, cur.filter((m) => m !== v)))
    },
  }))

  /** A coluna à mostra esconde a conversa: por cima dela ou em tela cheia. */
  function hidesChat(): 'over' | 'full' | null {
    const key = activeKey(), c = store.getState()
    const view = shown(key, isOpen(), c, key ? availFor(key) : NOTHING)
    return !view ? null : isOver(c, view) ? 'over' : c.fullscreen ? 'full' : null
  }

  /** A classe do `.chat-layout` do terminal, lida dos stores na hora. */
  function layoutClass(key: string): string {
    const c = store.getState()
    const view = model.effectiveView(columnState(key), availFor(key))
    // Por cima, a conversa fica montada e com a medida dela: o ponto da leitura não se perde.
    if (view && isOver(c, view)) return `chat-layout chat-layout--column-over chat-layout--over-${view}`
    if (!c.fullscreen) return 'chat-layout'
    return view ? `chat-layout chat-layout--column-full chat-layout--full-${view}` : 'chat-layout'
  }

  /**
   * O Navegador do botão do cabeçalho e do Alt+B: com ele à vista, fecha a
   * coluna; senão abre a aba do terminal, se ele ainda não tem, e mostra a vista.
   * Sem Chromium (ou outra recusa), a vista mostra o erro com a dica. Com a
   * abertura do terminal já a caminho, o aperto não faz nada; e, se o operador
   * foi a outro terminal durante a espera, a coluna dele fica como está.
   */
  async function toggleBrowser(projectId: number, engine: string): Promise<void> {
    const pane = second ? useStore.getState().beside : undefined
    const key = chatKey(projectId, engine, undefined, pane)
    if (opening.has(key)) return
    if (model.effectiveView(columnState(key), availFor(key)) === 'browser') {
      store.getState().closeColumn()
      return
    }
    if (!useBrowserStore.getState().tabs[key]) {
      // Tentar de novo começa limpo: o erro anterior sai.
      clearBrowserFailure(key)
      opening.add(key)
      try {
        await openBrowserTab(projectId, engine, ...paneArg(pane))
        setBrowserTab(key, true)
      } catch (err) {
        const e = err as BrowserApiError
        setBrowserFailure(key, { code: e.code, message: e.message, hint: e.hint })
      } finally {
        opening.delete(key)
      }
      if (activeKey() !== key) return
    }
    // `select`, não `toggle`: durante a espera o agente pode ter aberto a vista, e ela fica.
    store.getState().selectView('browser')
  }

  return { store, openKey, activeTerminal, activeKey, state: columnState, setRoom, hidesChat, layoutClass, toggleBrowser }
}

/** Os terminais com um `POST` de abertura a caminho: um segundo aperto não abre outro. */
const opening = new Set<string>()
const CLOSED: Persisted = { view: 'progress', previous: null, fullscreen: false, marks: {} }

const mainColumn = makeColumn(false)
/** A coluna da conversa principal. O nome sem dono é dela: fora da tela dividida, é a única. */
export const { store: useColumnStore, activeTerminal, state: columnState, setRoom, hidesChat: columnHidesChat, toggleBrowser: toggleBrowserView } = mainColumn
export const secondColumn = makeColumn(true)

/** A coluna do lado em que o componente está. */
export const useColumn = () => (usePane() ? secondColumn : mainColumn)
/** A coluna do lado em que a conversa está. */
export const columnOf = (localId?: string) => (localId && useStore.getState().beside === localId ? secondColumn : mainColumn)
/** A coluna que mostra o terminal `key` agora, se alguma. */
export const columnShowing = (key: string) => [mainColumn, secondColumn].find((c) => c.activeKey() === key)

/** A vista à mostra no terminal (projeto + motor); `null` com a coluna fechada. Assinatura de valor simples. */
export function useEffectiveView(projectId: number, engine: string): View | null {
  const key = useChatKey(projectId, engine), column = useColumn()
  const open = useStore((s) => !!s[column.openKey])
  const side = useSideStore((s) => !!s.sides[key])
  const browser = useBrowserStore((s) => !!s.tabs[key] || !!s.failed[key])
  return column.store((s) => shown(key, open, s, { side, browser }))
}

/** A vista à mostra cobre a conversa (celular ou área estreita). */
export const useColumnOver = (view: View | null): boolean => useColumn().store((s) => !!view && isOver(s, view))

/** Ouve os stores de que a classe depende. Do módulo: a mesma função em todo render. */
function subscribeLayout(cb: () => void): () => void {
  const offs = [useStore.subscribe(cb), useColumnStore.subscribe(cb), secondColumn.store.subscribe(cb), useSideStore.subscribe(cb), useBrowserStore.subscribe(cb)]
  return () => { for (const off of offs) off() }
}

/**
 * A classe do `.chat-layout`: com a coluna em tela cheia, o chat sai e ela cobre
 * a área (a lista de terminais fica). A vista vai junto, para o Zen saber que a
 * coluna do Acompanhamento sumiu e o chat precisa voltar. Uma assinatura só, que
 * devolve a string: quem a usa (o ChatView, caro) só redesenha quando a classe
 * muda, não a cada troca de aba, de vista ou de lateral.
 */
export function useChatLayoutClass(projectId: number, engine: string): string {
  const key = useChatKey(projectId, engine), column = useColumn()
  return useSyncExternalStore(subscribeLayout, () => column.layoutClass(key))
}

