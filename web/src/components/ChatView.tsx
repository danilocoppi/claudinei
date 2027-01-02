import { deferred } from '../deferred'
import {sameAccess} from '../sameAccess'
import { createPortal } from 'react-dom'
import { useTelaEstreita } from '../useTelaEstreita'
import { Fragment, forwardRef, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Virtuoso, type Components, type ContextProp, type ListProps } from 'react-virtuoso'
import { isBackgroundOnly } from '../../../shared/background-tasks'
import { useStore } from '../store'
import { stopSubagentTask } from '../api'
import { loadHistoryTail } from '../chat/loadTail'
import { EngineTabs } from './EngineTabs'
import { MessageBlock } from './MessageBlock'
import { DayLine, MessageTime } from './MessageTime'
import { ChatInput } from './ChatInput'
import { SelectionMenu, chatInputDisabled } from './SelectionMenu'
import { SelectionBar } from './SelectionBar'
import { useSelectionMenu } from '../chat/useSelectionMenu'
import { ConfirmDialog } from './ConfirmDialog'
import type { ChatItem, SessionInfo, SessionStatus } from '../types'
import { WsContext } from '../wsContext'
import { isEditableUserText } from '../chat/history'
import { parseStamp } from '../coldCache'
import { DelegatedTasks } from './ExecutorPanel'
import { IdleGuidance } from './Guidance'
import { RunningSubagents } from './RunningSubagents'
import { BackgroundProcesses } from './BackgroundProcesses'
import { CompactingIndicator } from './CompactingIndicator'
import { ReauthBanner } from './ReauthBanner'
import { InterruptedNotice } from './InterruptedNotice'
import { UsageLimitNotice } from './UsageLimitNotice'
import { ModelNotice } from './ModelNotice'
import { QueuePanel } from './QueuePanel'
import { TaskResultNotice } from './TaskResultNotice'
import { WakeRequestCards } from './WakeRequestCard'
import { GoalNotice } from './GoalNotice'
import { QuestionPanel } from './QuestionPanel'
import { ContextAlertBanner } from './ContextAlertBanner'
import { PermissionCard } from './PermissionCard'
import { ChatDock } from './ChatDock'
import { useTabLine } from '../tabDirectory'
import { currentRows, type ChatRow as ChatNode } from '../chat/rows'
import { useChatRows } from '../chat/useChatRows'
import { StepHeader } from './StepHeader'
import { nodeKey, useFirstItemIndex } from '../chat/nodes'
import { timeline } from '../chat/times'
import { anchor, anchorTarget, settleScroll } from '../chat/scrollTarget'
import { chatFollow, chatListRef, chatScroller, chatUserScroll, onConfirmed } from '../chat/listHandle'
import { loadOlderPage, isLoadingOlder, useLoadingOlder, markOlderWaiting, isOlderWaiting, useOlderWaiting } from '../chat/olderPages'
import { HistoryVisit, VisitNotice } from './HistoryVisit'
import { closeVisit, useVisit } from '../chat/historyVisit'
import { modalOpen } from '../keyboard'
import { closeFind } from '../chat/findRun'
import { useFindHighlight } from '../chat/findHighlight'
import { anchorMark, useMarks, useMarksSync } from '../marks/useMarks'
import { useMarksHighlight } from '../marks/paint'
import { shouldOpenFind } from '../keyboard'
import { FindBar } from './FindBar'
import { ActionGroup } from './ActionGroup'
import { InlineFileView } from './InlineFileView'
import { HeadsUpBand } from './HeadsUpBand'
import { Icon } from './Icon'
import { isAtBottom, SLACK } from '../scrollFollow'
import { prenderFimNaLargura, type FimNaLargura } from '../chat/widthPin'
import { MoreIcon } from './MenuIcons'
import { TerminalMenu } from './TerminalMenu'
import { ProgressButton } from './ProgressColumn'
import { hhmm } from './SideColumn'
import { useSideRead } from '../branch/sideStore'
import { RightColumn } from '../browser/RightColumn'
import { BrowserButton, ChatLogin, SideButton } from '../browser/BrowserButton'
import { useChatLayoutClass } from '../browser/columnStore'
import { useUndoStore } from '../undo/undoStore'
import { followupPreview } from '../chat/fileCitations'
import { attachTurns, editTargetOf, type TurnPlacement } from '../undo/attachTurns'
import { TurnLine } from './undo/TurnLine'
import { type PanelFocus } from './undo/ChangesPanel'
import { type UndoRequest } from './undo/UndoDialog'
import { useChatPages } from '../pages/useChatPages'
import { PageFullscreenHost } from './PageFullscreen'
import type { RewindTarget, TurnDto } from '../../../shared/undo'

export const PrivateCards = deferred(() => import('./PrivateCards').then(m=>m.PrivateCards))
const UndoDialog = deferred(() => import('./undo/UndoDialog').then(m => m.UndoDialog))
const ChangesPanel = deferred(() => import('./undo/ChangesPanel').then(m => m.ChangesPanel))
const EditFromHereDialog = deferred(() => import('./undo/EditFromHereDialog').then(m => m.EditFromHereDialog))

const EMPTY_ITEMS: ChatItem[] = []
const NO_LINES = new Map<number, TurnPlacement[]>()
/** Desfazer/Refazer da linha do turno: a tela de prévia do turno, ou do último desfazer dele. */
const undoRequestOf = (turn: TurnDto): UndoRequest => ({ turnIds: [turn.id] })
const redoRequestOf = (turn: TurnDto): UndoRequest | null => (turn.lastRun ? { redoRunId: turn.lastRun.id } : null)
// Cobre os avisos em lotes de 50 ms da lista e a remedição das novas linhas.
const FOLLOW_SETTLE_MS = 150
/** Teclas que rolam a conversa com o foco nela. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])

/** Só este trecho acompanha cada delta; o histórico e os controles não mudaram. */
function StreamingPreview({ localId }: { localId: string }) {
  const text = useStore((s) => s.hiddenChatId===localId ? '' : s.streaming[localId] ?? '')
  if (!text) return null
  return (
    <div data-testid="streaming-preview" style={{ margin: '8px 0', opacity: 0.75 }}>
      <div className="markdown" style={{ lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
        {followupPreview(text)}
        <span className="streaming-cursor" aria-hidden="true" style={{
          display: 'inline-block', width: 8, height: 14, marginLeft: 2, verticalAlign: 'text-bottom',
          background: 'var(--text-dim)', animation: 'blink 1s step-start infinite',
        }} />
      </div>
    </div>
  )
}

/**
 * Teto de páginas seguidas que só engordam o grupo do topo. Um turno longo de
 * ações pode ter milhares delas, e sem GPU cada página custa render na thread
 * principal: passou disso, espera o operador voltar ao topo.
 */
export const OLDER_CHAIN_LIMIT = 5

/** O que o topo e o rodapé da lista recebem do ChatView (via `context` da lista virtual). */
export interface ListContext {
  localId: string
  status: SessionStatus
  items: ChatItem[]
  backgroundTasks: SessionInfo['backgroundTasks']
  backgroundOnly: boolean
  compactingSince?: number
  hasStreaming: boolean
  space: number
  /**
   * Topo da lista: começo da conversa, página anterior chegando, convite a
   * carregar a anterior (o pedido falhou ou a sequência parou no teto), ou nada.
   */
  edge: 'start' | 'loading' | 'more' | null
  /** Pede a página anterior pelo mesmo carregador do topo (o convite `more`). */
  onLoadOlder: () => void
  /** O rodapé cresceu `grew` px (texto do streaming, indicadores). */
  onFooterGrow: (grew: number) => void
}

/** Topo da lista: o respiro de cima e o aviso de começo/carregando. */
function ListHeader({ context }: { context: ListContext }) {
  const { t } = useTranslation()
  return (
    <div className="chat-scroll__head">
      <div className="chat-scroll__inner chat-scroll__inner--top">
        {context.edge === 'start' && <div className="chat-edge" data-testid="chat-start">{t('chat.startOfConversation')}</div>}
        {context.edge === 'loading' && <div className="chat-edge" data-testid="chat-loading-older">{t('chat.loadingOlder')}</div>}
        {context.edge === 'more' && (
          <div className="chat-edge">
            <button type="button" className="chat-edge__more" data-testid="chat-load-older" onClick={context.onLoadOlder}>
              {t('chat.loadOlder')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Rodapé da lista: o que acompanha o turno em andamento.
 *
 * A lista virtual acompanha o fim quando entra item novo ou um item cresce, mas
 * não quando o RODAPÉ cresce — e é nele que o texto do streaming aumenta. O
 * ResizeObserver avisa o crescimento (depois do layout, sem forçar reflow a
 * cada pedaço) e o ChatView decide se puxa a tela.
 */
function ListFooter({ context }: { context: ListContext }) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDivElement>(null)
  const reports = useStore(s => s.agentReports[context.localId])
  const { onFooterGrow } = context
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let altura: number | undefined
    const observer = new ResizeObserver((entries) => {
      const h = entries[entries.length - 1].contentRect.height
      // A primeira medida é a de partida: só o que cresce depois puxa a tela.
      if (altura !== undefined && h > altura) onFooterGrow(h - altura)
      altura = h
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [onFooterGrow])
  const { localId, status, items, backgroundTasks, compactingSince, hasStreaming } = context
  return (
    <div className="chat-scroll__foot">
      <div ref={ref} className="chat-scroll__inner chat-scroll__inner--bottom" style={context.space ? { minHeight: context.space } : undefined}>
        <StreamingPreview localId={localId} />
        {/* Só o turno ativo pode ter chamadas Agent pendentes. Threads filhas
            do Codex têm sinal próprio e podem continuar após o turno do pai. */}
        {(status === 'working' || !!reports?.some(p => p.engine === 'codex')) ? <RunningSubagents
            key={localId} localId={localId}
            items={status === 'working' && !context.backgroundOnly ? items : EMPTY_ITEMS}
            progress={reports}
            backgroundTasks={backgroundTasks}
            onStopTask={(taskId) => { void stopSubagentTask(localId, taskId).catch(() => {}) }}
          /> : <IdleGuidance localId={localId}/>}
        <BackgroundProcesses localId={localId} tasks={backgroundTasks}
          onStopTask={(taskId) => stopSubagentTask(localId, taskId)} />
        {/* Compactando, os pontinhos não dizem nada: é uma espera longa e com
            nome — a linha mostra o que está acontecendo e há quanto tempo. */}
        {status === 'working' && !hasStreaming && (!context.backgroundOnly || compactingSince != null) && (
          compactingSince
            ? <CompactingIndicator since={compactingSince} />
            : (
              <div className="typing" data-testid="typing-indicator" aria-label={t('chat.processing')}>
                <span /><span /><span />
              </div>
            )
        )}
      </div>
    </div>
  )
}

/** As linhas da lista com a mesma coluna (largura e folha) do topo e do rodapé. */
const SheetList = forwardRef<HTMLDivElement, ListProps & ContextProp<ListContext>>(
  function SheetList({ context: _context, ...props }, ref) {
    return <div {...props} ref={ref} className="chat-scroll__inner chat-scroll__inner--list" />
  },
)

/** Fora do componente: objetos novos a cada render remontariam topo e rodapé. */
export const LIST_COMPONENTS: Components<ChatNode, ListContext> = { Header: ListHeader, Footer: ListFooter, List: SheetList }
const computeNodeKey = (_index: number, node: ChatNode) => nodeKey(node)
const firstItemOf = (node: ChatNode) => (node.kind !== 'item' ? node.items[0].item : node.item)

const tabPositions=new Map<string,NonNullable<ReturnType<typeof anchor>>>()

export function RawButton({session,parallel=false}:{session:SessionInfo;parallel?:boolean}){
  const { t } = useTranslation()
  const ws = useContext(WsContext)
  const acp=useStore(s=>s.engines.find(e=>e.id===session.engine)?.acp)
  const openTerminal=useStore(s=>s.openTerminal)
  function current(){
    const s=useStore.getState()
    return s.view==='chat'&&(parallel?s.beside:s.activeLocalId)===session.localId&&
      !!s.sessions[session.localId]&&s.sessions[session.localId].generation===session.generation&&
      s.sessions[session.localId].engineSessionId===session.engineSessionId
  }
  const [handoffDialog, setHandoffDialog] = useState(false)
  const [pending, setPending] = useState(false)
  // A chave do botão muda junto com sessão e geração. Um interrupt
  // atrasado não pode abrir o Raw de outra execução.
  useEffect(() => {
    if (!pending) return
    if (!current()) {setPending(false);return}
    if (session.status==='working') {
      const timer=setTimeout(()=>setPending(false),5000)
      return ()=>clearTimeout(timer)
    }
    setPending(false)
    if (session.status==='idle'||session.status==='needs_attention'||session.status==='starting')
      openTerminal(session.localId)
  }, [pending,session.status,session.localId])

  if (acp) return null
  // A aba pode estar aguardando a primeira mensagem, ainda sem conversa nativa.
  const canOpenTerminal =
    session?.status === 'idle' || session?.status === 'needs_attention' ||
    session?.status === 'working' || session?.status === 'starting'

  const handleOpenTerminal = () => {
    if (!current()) return
    if (session.status === 'working') { setHandoffDialog(true); return }
    openTerminal(session.localId)
  }

  return <>
        <button className="ghost hdr-btn"
                aria-label={t('chat.openInTerminal')} disabled={!canOpenTerminal||pending}
                title={!canOpenTerminal ? t('chat.handoffUnavailable') : t('chat.openInTerminal')}
                onClick={handleOpenTerminal}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
               strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 10 3 2-3 2" /><path d="M13 15h4" />
          </svg>
          <span className="btn-label">{t('chat.openInTerminal')}</span>
        </button>
      {handoffDialog && (
        <ConfirmDialog
          title={t('chat.handoffTitle')}
          message={t('chat.handoffWorking')}
          onConfirm={() => {
            setHandoffDialog(false)
            if (!current()) return
            ws?.send({ type: 'interrupt', localId: session.localId })
            setPending(true)
          }}
          onClose={() => setHandoffDialog(false)}
        />
      )}
  </>
}

export function useVisibleItems(id?:string){
  const previous=useRef<{id?:string;items:ChatItem[]}>()
  const items=useStore(s=>id&&id===s.hiddenChatId&&previous.current?.id===id
    ?previous.current.items:(id&&s.chat[id])||EMPTY_ITEMS)
  useLayoutEffect(()=>{previous.current={id,items}},[id,items])
  return items
}

export function ChatView() {
  const cardOwner=useStore(s=>s.me?.isAdmin && s.view==='chat' ? s.me.id : undefined)
  const { t } = useTranslation()
  const activeLocalId = useStore((s) => s.activeLocalId)
  const session = useStore((s) => activeLocalId ? s.sessions[activeLocalId] : undefined)
  const project = useStore((s) => s.projects.find((p) => p.id === session?.projectId))
  // Contagem, não `filter`: um selector que devolve array novo re-renderiza o
  // chat a cada atualização do store.
  const pastaCompartilhada = useStore((s) => s.projects.filter((p) => p.path === project?.path).length > 1)
  // Ramo (`/fork`): o nome do original, só enquanto ele está na lista (apagado, o servidor zera o `forkedFrom`).
  const ramoDe = useStore((s) => (project?.forkedFrom != null ? s.projects.find((p) => p.id === project.forkedFrom)?.name : undefined))
  const items = useVisibleItems(activeLocalId)
  const hasStreaming = useStore((s) => !!(activeLocalId && activeLocalId!==s.hiddenChatId && s.streaming[activeLocalId]))
  const loadedEngineSessionId = useStore((s) => activeLocalId ? s.historyLoadedFor[activeLocalId] : undefined)
  const turnReload = useStore(s => s.turnReload === activeLocalId)
  const setHistoryTail = useStore((s) => s.setHistoryTail)
  const markHistoryLoaded = useStore((s) => s.markHistoryLoaded)
  const openTerminal = useStore((s) => s.openTerminal)
  // A conversa lateral do terminal da aba: lida aqui; quem a mostra é a coluna da
  // direita (RightColumn), que a assina. Os eventos redesenham a coluna, não o chat.
  useSideRead(session?.projectId ?? 0, session?.engine ?? '')
  // Com a coluna da direita em tela cheia, o chat sai (só uma string: o chat não redesenha à toa).
  const layoutClass = useChatLayoutClass(session?.projectId ?? 0, session?.engine ?? '')
  const [editing, setEditing] = useState<{ localId: string; target: RewindTarget; text: string; key?: string; index: number } | null>(null)
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)
  const [following, setFollowing] = useState(true)
  const historyCursor = useStore((s) => activeLocalId ? s.historyCursor[activeLocalId] : undefined)
  const olderLoading = useLoadingOlder(activeLocalId)
  const olderWaiting = useOlderWaiting(activeLocalId)
  const findOpen = useStore((s) => !!activeLocalId && s.find?.localId === activeLocalId)
  // O termo a destacar só depois de buscar (o que se digita ainda não é busca).
  const findQ = useStore((s) => (activeLocalId && s.find?.localId === activeLocalId && s.find.hits.length > 0 ? s.find.q : ''))
  const findKey = useStore((s) => (activeLocalId && s.find?.localId === activeLocalId ? s.find.currentKey : null))
  const scrollerRef = chatScroller
  const visit = useVisit(s => s.visit?.localId === activeLocalId ? s.visit : null)
  const visiting = !!visit
  const wrapRef = useRef<HTMLDivElement>(null)
  const setLive = useCallback((el: HTMLDivElement | null) => { if (el) el.inert = visiting }, [visiting])
  // Menu, barrinha e pintura usam a lista visível. O acompanhamento do fim
  // e a restauração da âncora continuam ligados à lista ao vivo.
  const visitScroller = useRef<HTMLElement | null>(null)
  const visibleScroller = visiting ? visitScroller : scrollerRef
  const selMenu = useSelectionMenu(visibleScroller, activeLocalId ?? '')
  const mainRef = useRef<HTMLDivElement>(null)
  const followingRef = useRef(following)
  const follow = useCallback((value: boolean) => {
    followingRef.current = value
    setFollowing(value)
  }, [])
  useEffect(()=>{
    const root=wrapRef.current
    const end=()=>{
      closeVisit()
      requestAnimationFrame(()=>{
        if(root!==wrapRef.current || useStore.getState().activeLocalId!==activeLocalId)return
        follow(true)
        chatListRef.current?.scrollToIndex({index:'LAST',align:'end'})
      })
    }
    root?.addEventListener('claudinei:result-end',end)
    return ()=>root?.removeEventListener('claudinei:result-end',end)
  },[activeLocalId,follow])
  // A lista avisa o fim em lotes de 50 ms. Durante uma rajada a linha nova
  // pode ter mais que SLACK antes da medição da anterior terminar.
  const measuringUntil = useRef(0)
  const gestureUntil = useRef(0)
  const followOutput = useCallback((atBottom: boolean) =>
    followingRef.current && (atBottom || performance.now() < measuringUntil.current) ? 'auto' as const : false, [])
  const onBottom = useCallback((atBottom: boolean) => {
    if (!atBottom && followingRef.current && performance.now() < measuringUntil.current) {
      const el = scrollerRef.current
      if (el && !isAtBottom(el)) el.scrollTop = el.scrollHeight
      return
    }
    follow(atBottom)
  }, [follow])
  // A busca solta o "grudado no fim" ao levar a tela a uma ocorrência.
  useEffect(() => {
    chatFollow.release = () => { measuringUntil.current = 0; follow(false) }
    return () => { chatFollow.release = () => {} }
  }, [follow])

  const { rows: nodes, space, selected: deferTail } = useChatRows(items, session, following, scrollerRef)
  // Sem cursor a conversa é nova, ou a leitura não achou nada: não há o que
  // carregar acima. Motor sem páginas entrega tudo de uma vez, com `atStart`.
  const fromStart = !historyCursor || historyCursor.atStart
  // Até quando os turnos já acabaram: com o terminal trabalhando, o fim do último
  // (o carimbo não anda no meio do turno), ou NaN se a sessão ainda não tem um.
  // Desfazer turno: os turnos do terminal ao abrir; a linha de cada um vai
  // depois do último item do bloco dele. O cálculo só refaz quando a lista de
  // itens ou de turnos troca (o texto do streaming mora fora de `items`).
  const [undoPanel, setUndoPanel] = useState<PanelFocus | null>(null)
  const [undoDialog, setUndoDialog] = useState<UndoRequest | null>(null)
  const openUndo = useCallback((turn: TurnDto) => setUndoDialog(undoRequestOf(turn)), [])
  const openRedo = useCallback((turn: TurnDto) => setUndoDialog(redoRequestOf(turn)), [])
  // Lista vazia conta como nenhuma: a carga sem turnos não redesenha a conversa.
  const undoTurns = useUndoStore((s) => {
    const turns = activeLocalId ? s.byLocal[activeLocalId]?.turns : undefined
    return turns && turns.length > 0 ? turns : undefined
  })
  const atStart = !!historyCursor?.atStart
  useEffect(() => {
    setUndoPanel(null)
    setUndoDialog(null)
    setEditing(null)
    if (!activeLocalId) return
    useUndoStore.getState().load(activeLocalId).catch((e) => console.warn('[undo] turnos não carregaram', e))
  }, [activeLocalId, session?.generation])
  const turnLines = useMemo(() => {
    if (!undoTurns || undoTurns.length === 0) return NO_LINES
    const byAfter = new Map<number, TurnPlacement[]>()
    for (const p of attachTurns(items, undoTurns)) {
      // Antes do primeiro item só com a conversa inteira carregada: senão o
      // turno é de uma página antiga e a linha entra quando ela chegar.
      if (p.afterIndex < 0 && !atStart) continue
      const list = byAfter.get(p.afterIndex)
      if (list) list.push(p)
      else byAfter.set(p.afterIndex, [p])
    }
    return byAfter
  }, [items, undoTurns, atStart])
  const pagesAt = useChatPages(activeLocalId ?? null, session?.engineSessionId ?? null, items, undoTurns, atStart)
  const firstItemIndex = useFirstItemIndex(activeLocalId ?? undefined, nodes)
  const endIndex = firstItemIndex + nodes.length
  const previousEnd = useRef(endIndex)
  useLayoutEffect(() => {
    const now = performance.now()
    if (endIndex > previousEnd.current && followingRef.current && now >= gestureUntil.current) {
      measuringUntil.current = now + FOLLOW_SETTLE_MS
    }
    previousEnd.current = endIndex
  }, [endIndex])

  // D4: (re)carrega o histórico sempre que a sessão ativa tiver um engineSessionId
  // ainda não carregado — cobre reviver e retorno do terminal, não só abertura inicial.
  // Sem engineSessionId (sessão nova em 'starting', o init só chega com a 1ª
  // mensagem), busca mesmo assim: o backend devolve o PREVIEW da conversa que o
  // --continue vai retomar, para o operador se contextualizar. A chave sentinela
  // '(preview)' garante que o histórico real substitua o preview quando o init chegar.
  // O preview também vale em in_terminal/stopped SEM id: o TUI pode ter conversado
  // sem o Claudinei capturar o id da sessão (terminal aberto antes da 1ª mensagem,
  // restart do servidor com a sessão no terminal) — quem decide se há algo para
  // mostrar é o servidor (continue_latest + última conversa da pasta).
  // Depende só da entrada de historyLoadedFor da sessão ativa (não do objeto inteiro),
  // pra não re-disparar o efeito quando outra sessão termina de carregar o histórico dela.
  useEffect(() => {
    if (!activeLocalId || !session) return
    const key = session.engineSessionId
      ?? (['starting', 'in_terminal', 'stopped'].includes(session.status) ? '(preview)' : null)
    if (!key || loadedEngineSessionId === key || (turnReload && deferTail)) return
    // Só a releitura mais recente da sessão chega a este callback (ver loadHistoryTail).
    loadHistoryTail(activeLocalId, key, (page) => {
      // Preview vazio não apaga nada. No resto, a reconciliação por chave não
      // deixa a releitura ENCOLHER a conversa: as páginas antigas já carregadas
      // ficam (num turno longo, loadHistoryTail lê para trás até encostar nelas),
      // o que não mudou mantém o objeto (o bloco não re-renderiza), o ao vivo é
      // trocado pelo confirmado — com as flags que só o transcript tem
      // (fromEngine, isApiError) — e o ao vivo que o transcript não tem (a
      // mensagem otimista, avisos de erro, `!comando`) fica onde estava. Página
      // vazia da mesma conversa não apaga nada. Ver chat/reconcile.ts.
      if (page.events.length > 0 || key !== '(preview)') setHistoryTail(activeLocalId, page, key)
      markHistoryLoaded(activeLocalId, key)
    }).catch((err) => {
      // NÃO marca como carregado: o próximo disparo do efeito (troca de sessão,
      // mudança de status, invalidação por reconexão) tenta de novo. Sem este
      // catch, a falha virava unhandled rejection e o histórico nunca carregava.
      console.error('[chat] falha ao carregar histórico', err)
    })
  }, [activeLocalId, session?.generation, session?.engineSessionId, session?.status, loadedEngineSessionId, turnReload, deferTail])

  /**
   * O auto-scroll só puxa a tela se ela estiver PRESA no fim.
   *
   * Antes puxava sempre, a cada pedaço que chegava — e ler algo que passou
   * enquanto o agente escrevia era impossível: a barra voltava sozinha antes de
   * dar tempo. Quem solta e prende é a própria rolagem: a lista virtual avisa
   * quando a tela sai ou volta ao fim (`atBottomStateChange`, com a folga do
   * scrollFollow.ts) e só acompanha item novo com ela presa (`followOutput`).
   *
   * O rodapé que cresce (streaming) a lista não acompanha: aqui. Só puxa se a
   * tela estava no fim ANTES de crescer — o aviso da lista chega em lotes de
   * 50 ms, e quem acabou de subir para ler não pode ser puxado de volta.
   */
  const onFooterGrow = useCallback((grew: number) => {
    const el = scrollerRef.current
    if (!el || !followingRef.current) return
    // Estava no fim antes de o rodapé crescer `grew` px: a folga conta o crescimento.
    if (!isAtBottom(el, SLACK + grew)) return
    el.scrollTop = el.scrollHeight
  }, [])
  // A página viva que cresce dentro do cartão puxa do mesmo jeito (listHandle.ts).
  useEffect(() => {
    chatFollow.grew = onFooterGrow
    return () => { chatFollow.grew = () => {} }
  }, [onFooterGrow])
  // Gestos de rolagem do operador (não as rolagens da própria lista): a busca
  // usa para não levar a tela a uma ocorrência que chegou depois de ele voltar a ler.
  const soltarGestos = useRef<(() => void) | null>(null)
  // O "prender no fim" da largura que muda; a lista avisa a altura total que se acomoda.
  const fimNaLargura = useRef<FimNaLargura | null>(null)
  const onTotalHeight = useCallback(() => { fimNaLargura.current?.alturaMudou() }, [])
  const setScroller = useCallback((el: HTMLElement | Window | null) => {
    scrollerRef.current = el instanceof HTMLElement ? el : null
    soltarGestos.current?.()
    soltarGestos.current = null
    if (!(el instanceof HTMLElement)) return
    const gesto = () => {
      chatUserScroll.n++
      measuringUntil.current = 0
      gestureUntil.current = performance.now() + FOLLOW_SETTLE_MS
      fimNaLargura.current?.gesto()
    }
    // Solta antes do próximo lote da lista, mesmo se chegarem mais linhas.
    const rolou = () => {
      if (followingRef.current && performance.now() < gestureUntil.current && !isAtBottom(el)) follow(false)
    }
    const tecla = (e: KeyboardEvent) => { if (SCROLL_KEYS.has(e.key)) gesto() }
    const opts = { passive: true } as const
    el.addEventListener('scroll', rolou, opts)
    el.addEventListener('wheel', gesto, opts)
    el.addEventListener('touchmove', gesto, opts)
    el.addEventListener('mousedown', gesto, opts)
    el.addEventListener('keydown', tecla)
    // A coluna da direita que abre ou fecha muda a largura da rolagem: quem
    // estava no fim volta e segue preso enquanto a lista remede (chat/widthPin.ts).
    const fim = prenderFimNaLargura(el, () => followingRef.current)
    fimNaLargura.current = fim
    soltarGestos.current = () => {
      el.removeEventListener('scroll', rolou)
      el.removeEventListener('wheel', gesto)
      el.removeEventListener('touchmove', gesto)
      el.removeEventListener('mousedown', gesto)
      el.removeEventListener('keydown', tecla)
      fim.soltar()
      if (fimNaLargura.current === fim) fimNaLargura.current = null
    }
  }, [follow])
  // Garantia redundante: a lista já chama `scrollerRef(null)` ao desmontar, o
  // que solta tudo acima; se um dia deixar de chamar, a desmontagem solta aqui.
  useEffect(() => () => { soltarGestos.current?.(); soltarGestos.current = null }, [])

  /**
   * Página anterior ao chegar no topo, pelo carregador único da conversa
   * (chat/olderPages.ts: um pedido por vez por sessão, com o `before` do
   * cursor). Falhou: não marca o começo; a próxima chegada ao topo tenta de
   * novo (sem laço).
   */
  const loadOlder = useCallback(() => {
    if (!activeLocalId) return
    const id = activeLocalId
    const pedir = (seguidas = 0) => {
      if (useVisit.getState().visit || isLoadingOlder(id)) return
      const pedido = loadOlderPage(id)
      if (!pedido) return
      void pedido.then((r) => {
        if (!r.ok) { markOlderWaiting(id); return }
        // O topo não ganhou nó novo: a lista não avisa o topo de novo. Segue
        // para a anterior; o cursor andou para trás, então não é laço.
        if (!r.topUnchanged) return
        // O operador foi para outro terminal: a sequência para aqui (a
        // página que já veio entrou na conversa dela).
        if (useStore.getState().activeLocalId !== id) return
        if (seguidas + 1 >= OLDER_CHAIN_LIMIT) { markOlderWaiting(id); return }
        pedir(seguidas + 1)
      })
    }
    pedir()
  }, [activeLocalId])
  // Depois de uma falha ou do teto da sequência, voltar ao topo pede de novo:
  // o `startReached` não repete o mesmo índice. Só nesses casos — ao abrir a
  // conversa a lista passa pelo topo antes de descer ao fim, e isso não é
  // pedido do operador.
  const onAtTop = useCallback((atTop: boolean) => {
    if (atTop && activeLocalId && isOlderWaiting(activeLocalId)) loadOlder()
  }, [activeLocalId, loadOlder])

  // Terminal novo é conversa nova: chega-se no fim dela, não preso onde se estava.
  useLayoutEffect(()=>useStore.subscribe((next,previous)=>{
    if(!sameAccess(previous.me,next.me)){tabPositions.clear();return}
    const id=previous.activeLocalId
    if(id===next.activeLocalId && previous.view===next.view) return
    if(!id || !next.activeLocalId || next.view!=='chat' || previous.view!=='chat' ||
       previous.sessions[id]?.projectId!==next.sessions[next.activeLocalId]?.projectId){
      tabPositions.clear()
      return
    }
    if(!previous.sessions[id]?.tabId)return
    const el=scrollerRef.current
    if(!el) return
    const saved=!followingRef.current && anchor(el)
    if(saved) tabPositions.set(id,saved)
    else tabPositions.delete(id)
  }),[])
  useLayoutEffect(()=>()=>tabPositions.clear(),[])
  useEffect(() => {
    measuringUntil.current = gestureUntil.current = 0
    const saved=activeLocalId && tabPositions.get(activeLocalId)
    const el=scrollerRef.current
    const target=saved && anchorTarget(currentRows(useStore.getState(),activeLocalId!),saved)
    follow(!target)
    if(el && target) return settleScroll(el,target,()=>scrollerRef.current===el && useStore.getState().activeLocalId===activeLocalId)
  }, [activeLocalId, follow])

  // A busca é de uma conversa só: trocar de terminal (ou sair do chat) a fecha
  // e cancela o pedido no ar — nada dela cai em outra conversa.
  useEffect(() => {
    const f = useStore.getState().find
    if (f && f.localId !== activeLocalId) closeFind()
  }, [activeLocalId])
  useEffect(() => () => { closeFind(); closeVisit() }, [])
  useLayoutEffect(() => {
    let unsubscribe: (() => void) | undefined
    let saved: { id: string; anchor: ReturnType<typeof anchor>; top: number; height: number; follow: boolean; focus: HTMLElement | null; range?: Range } | undefined
    const stop = useVisit.subscribe(({ visit }, prev) => {
      const live = scrollerRef.current
      if (!live) return
      if (visit && !prev.visit) {
        const selection = document.getSelection()
        const range = selection?.rangeCount && live.contains(selection.anchorNode) ? selection.getRangeAt(0).cloneRange() : undefined
        const first = anchor(live)
        if (first) {
          const key = first.key.replace(/^[sg]:/, '')
          if (key.startsWith('l')) unsubscribe = onConfirmed(visit.localId, key, next => {
            if (next) first.key = first.key.replace(key, next)
          })
        }
        saved = { id: visit.localId, anchor: first, top: live.scrollTop, height: live.clientHeight, follow: followingRef.current, range,
          focus: document.activeElement instanceof HTMLElement ? document.activeElement : null }
      } else if (saved && !visit && prev.visit) {
        unsubscribe?.()
        const old = saved
        saved = undefined
        if (useStore.getState().activeLocalId !== old.id || !live.isConnected) return
        // Um painel que chegou durante a visita ocupa parte da área de
        // leitura. Ir ao fim nesse caso esconderia a primeira mensagem.
        const session = useStore.getState().sessions[old.id]
        const shorter = live.clientHeight < old.height && !!(session?.pendingQuestion || session?.pendingPermissions?.length)
        const stick = old.follow && !shorter
        if (!stick) measuringUntil.current = 0
        follow(stick)
        const target = !stick && old.anchor && anchorTarget(currentRows(useStore.getState(), old.id), old.anchor)
        if (target) settleScroll(live, target, () => !useVisit.getState().visit && scrollerRef.current === live)
        else live.scrollTop = stick ? live.scrollHeight : old.top
        requestAnimationFrame(() => {
          if (useVisit.getState().visit || scrollerRef.current !== live || !live.isConnected) return
          const focus = old.focus?.isConnected ? old.focus : mainRef.current?.querySelector<HTMLElement>('.chat-compose__area')
          focus?.focus({ preventScroll: true })
          if (old.range?.startContainer.isConnected && live.contains(old.range.commonAncestorContainer)) {
            const sel = document.getSelection()
            sel?.removeAllRanges()
            sel?.addRange(old.range)
          }
        })
      }
    })
    return () => { stop(); unsubscribe?.() }
  }, [follow])

  // A combinação de buscar (Ctrl+F, ⌘F no Mac, por padrão): a busca do Claudinei
  // com o foco no chat, no campo de mensagem ou em nada; nos outros lugares, e
  // com a barra já aberta, a do navegador (ver shouldOpenFind).
  useEffect(() => {
    if (!activeLocalId) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if(useStore.getState().beside && (!(e.target instanceof Element)||!mainRef.current?.contains(e.target))) return
      if (e.key === 'Escape' && !modalOpen(e.target)) {
        const state = useVisit.getState()
        if (!(state.visit || state.pending || state.notice)) return
        if (e.target instanceof Element && e.target !== document.body && !mainRef.current?.contains(e.target)) return
        e.preventDefault()
        if (useStore.getState().find) closeFind()
        else closeVisit()
        return
      }
      const campo = mainRef.current?.querySelector<HTMLElement>('.chat-compose__area') ?? null
      const st = useStore.getState()
      if (!shouldOpenFind(e, campo, st.find?.localId === activeLocalId)) return
      e.preventDefault()
      st.openFind(activeLocalId)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeLocalId])

  // Destaque do termo nas entradas montadas: quando a busca ou a ocorrência
  // atual (dobras que abriram) mudam, e quando a faixa montada da lista muda
  // (rangeChanged). Evento novo da conversa não repinta: a conversa ativa é a
  // parte cara da página, e o item novo só é pintado quando a faixa andar.
  const paintFind = useFindHighlight(wrapRef, findQ)
  useEffect(() => { if (findQ) paintFind() }, [findQ, findKey, visiting, paintFind])

  // Marcas do operador do terminal da aba, pintadas pelo mesmo caminho: quando
  // as marcas mudam, a faixa montada da lista muda, uma dobra abre, um caminho
  // vira link de arquivo (os nós de texto são trocados) ou o histórico relido
  // confirma as chaves do fim do turno. Nunca a cada evento de streaming.
  const markProjectId = session?.projectId ?? 0
  const markEngine = session?.engine ?? ''
  useMarksSync(markProjectId, markEngine)
  const marks = useMarks(markProjectId, markEngine)
  const onAnchor = useCallback((id: number, pos: number) => anchorMark(markProjectId, id, pos), [markProjectId])
  const paintMarks = useMarksHighlight(visibleScroller, marks, session?.engineSessionId ?? null, onAnchor)
  useEffect(() => { paintMarks() }, [findKey, loadedEngineSessionId, visiting, paintMarks])
  // Fora do React (sem redesenhar o chat): só duas comparações por mudança do store.
  useEffect(() => useStore.subscribe((s, prev) => {
    if (s.fileResolved !== prev.fileResolved
      || (activeLocalId !== undefined && s.folds[activeLocalId] !== prev.folds[activeLocalId])) paintMarks()
  }), [activeLocalId, paintMarks])
  const onRangeChanged = useCallback(() => { paintFind(); paintMarks() }, [paintFind, paintMarks])

  // Se o operador sair durante o deploy, ainda deve receber o fim dele.
  // Uma aba escondida também não pode dar a resposta por lida nas outras.
  const backgroundOnly = !!session && isBackgroundOnly(session)
  useVisibleRead(session,mainRef)

  // Lápis de editar: só nas últimas 5 mensagens do usuário (não-subagente). A que
  // entrou no meio do turno também tem, mas não conta: dela não dá para voltar.
  const editableIdx = useMemo(() => {
    const indices = new Set<number>()
    let need = 5
    for (let i = items.length - 1; i >= 0 && need > 0; i--) {
      const it = items[i]
      if (isEditableUserText(it)) { indices.add(i); if (!it.midTurn) need-- }
    }
    return indices
  }, [items])
  // Editar abre "editar a partir daqui" (o aviso de interrupção, com o agente
  // trabalhando, fica dentro do diálogo). Estável entre renders (só muda com a
  // sessão): é o que permite ao MessageBlock ser memoizado — uma closure nova
  // por render furaria o memo em todos os blocos editáveis. O chat e os turnos
  // são lidos na hora do clique, não capturados.
  const localId = session?.localId
  const handleEdit = useCallback((text: string, key?: string) => {
    if (!localId) return
    const chat = useStore.getState().chat[localId] ?? EMPTY_ITEMS
    // Pela chave; sem ela, a última mensagem do operador com o mesmo texto.
    let index = key ? chat.findIndex((it) => it.key === key) : -1
    for (let i = chat.length - 1; index < 0 && i >= 0; i--) {
      const it = chat[i]
      if (it.kind === 'user_text' && it.text === text) index = i
    }
    if (index < 0) return
    const target = editTargetOf(chat, useUndoStore.getState().byLocal[localId]?.turns, index)
    setEditing({ localId, target, text, key, index })
  }, [localId])

  // Sem git, a linha lê as ferramentas do bloco do turno; com git, não lê item nenhum.
  const turnLinesAt = useCallback((at: number) => turnLines.get(at)?.map((p) => (
    <TurnLine key={p.turn.id} turn={p.turn} onOpen={setUndoPanel} onUndo={openUndo} onRedo={openRedo}
              items={p.turn.state === 'no_git' && p.itemIndex !== null ? items.slice(p.itemIndex, p.afterIndex + 1) : EMPTY_ITEMS} />
  )), [turnLines, items, openUndo, openRedo])
  const lastDelivery = useMemo(() => {
    if (!menuAt) return
    let last: TurnPlacement | undefined
    for (const lines of turnLines.values()) for (const p of lines) {
      if (p.itemIndex !== null && p.turn.state !== 'running' && (!last || p.turn.id > last.turn.id)) last = p
    }
    return last?.turn
  }, [menuAt, turnLines])
  const renderNode = useChatRenderer(nodes,items,session,fromStart,undefined,pagesAt,turnLinesAt,visiting,editableIdx,handleEdit)
  const edge: ListContext['edge'] = nodes.length === 0 ? null
    : historyCursor?.atStart ? 'start'
    : olderLoading ? 'loading'
    : olderWaiting ? 'more' : null
  const listContext = useMemo<ListContext | null>(() => session ? {
    localId: session.localId,
    status: session.status,
    items,
    backgroundTasks: session.backgroundTasks,
    backgroundOnly,
    compactingSince: session.compactingSince,
    hasStreaming, space,
    edge,
    onLoadOlder: loadOlder,
    onFooterGrow,
  } : null, [session?.localId, session?.status, backgroundOnly, session?.backgroundTasks, session?.compactingSince, items, hasStreaming, space, edge, loadOlder, onFooterGrow])

  // Na tela estreita as ações da conversa moram na barra do alto, ao lado do nome.
  // Com duas conversas, não: a barra não diria de qual das duas elas são.
  const narrow = useTelaEstreita()
  const split = useStore(s => !!s.beside)
  const from = useTabLine(activeLocalId)
  const [topbar, setTopbar] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => { setTopbar(narrow && !split ? document.getElementById('topbar-actions') : null) }, [narrow, split])

  if (!session || !project || !listContext) return <div style={{ padding: 24 }}>{t('chat.select')}</div>

  // O acompanhamento de tarefas longas é do terminal: projeto + motor da aba.
  const engine = session.engine
  const moreButton = (
    <button className="ghost chat-header__more" title={t('sidebar.options')} aria-label={t('sidebar.options')}
            onClick={(e) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
              setMenuAt({ x: r.left, y: r.bottom + 6 })
            }}>
      <MoreIcon size={14} />
    </button>
  )
  const viewButtons = <>
    <ProgressButton projectId={session.projectId} engine={engine} sessionStatus={session.status} />
    <SideButton projectId={session.projectId} engine={engine} />
    <BrowserButton projectId={session.projectId} engine={engine} tabId={session.extraTab ? session.tabId : undefined} />
    <RawButton key={JSON.stringify([session.localId,session.generation,session.engineSessionId])} session={session}/>
  </>

  return (
    <div className={layoutClass}>
    <div className="chat-main" ref={mainRef}>
      {/* O `display` mora no CSS (.chat-header), não aqui: o modo Zen esconde o
          cabeçalho por `.app.zen .chat-header`. */}
      <div className="chat-header" style={{ alignItems: 'center', gap: 10, padding: '12px 20px', borderBottom: '1px solid var(--glass-border)' }}>
        {/* O mesmo menu do cartão da lista, aqui no título: quem está lendo a
            conversa não devia ter que voltar à barra lateral para renomear o
            terminal ou abrir a pasta dele. */}
        {!topbar && moreButton}
        {/* Ícone + nome num só bloco para o celular poder escondê-los: lá a topbar
            já mostra o nome do projeto, e repeti-lo custava uma linha inteira
            de um cabeçalho que precisa caber em uma. */}
        <span className="chat-header__project">
          <Icon value={project.icon} size={20} />
          <strong>{project.name}</strong>
          {pastaCompartilhada && (
            <span className="chat-header__shared" data-testid="shared-path" title={t('chat.sharedPathTitle')}>
              ⫽ {t('chat.sharedPath')}
            </span>
          )}
          {ramoDe != null && (
            <span className="chat-header__fork">
              {project.forkedCutAt && hhmm(project.forkedCutAt)
                ? `${t('branch.fork.of', { name: ramoDe })} · ${t('branch.side.copyUntil', { time: hhmm(project.forkedCutAt) })}`
                : t('branch.fork.of', { name: ramoDe })}
            </span>
          )}
        </span>
        <EngineTabs key={session.projectId} projectId={session.projectId} activeLocalId={session.localId} />
        {session.status === 'dead' && session.detail && (
          <span style={{ color: 'var(--err)' }}>{session.detail.slice(0, 140)}</span>
        )}
        {!topbar && viewButtons}
      </div>
      {topbar && createPortal(<>{viewButtons}{moreButton}</>, topbar)}
      {menuAt && <TerminalMenu project={project} localId={session.localId} x={menuAt.x} y={menuAt.y} onDone={() => setMenuAt(null)}
        onDelivery={!visiting && lastDelivery ? () => setUndoPanel(lastDelivery.state === 'no_git'
          ? { declared: [], deliveryId: lastDelivery.id } : { turnId: lastDelivery.id }) : undefined} />}
      {selMenu.menu && <SelectionMenu state={selMenu.menu} localId={session.localId} onClose={selMenu.close} />}
      {selMenu.bar && <SelectionBar state={selMenu.bar} localId={session.localId} onClose={selMenu.closeBar} onMore={selMenu.open} />}
      {findOpen && <FindBar key={`find:${session.localId}`} localId={session.localId} />}
      <div className="chat-scroll-wrap" data-window-for={session.localId} data-visiting={visiting || undefined} ref={wrapRef}>
      <VisitNotice />
      {visit && <HistoryVisit visit={visit} paint={onRangeChanged} scroller={visitScroller} />}
      <div className="chat-live" aria-hidden={visiting || undefined} ref={setLive}>
      {/* Lista virtual: só os nós perto da tela ficam montados. As sequências
          de ações (tool_call/thinking) viram um grupo colapsável; a chave de
          cada linha é a do item (no grupo, a do primeiro), estável enquanto a
          cauda cresce e quando páginas antigas entram no topo. `key` por
          sessão: terminal novo é lista nova, aberta no fim. */}
      <Virtuoso<ChatNode, ListContext>
        key={session.localId}
        ref={chatListRef}
        data-testid="chat-scroll"
        className="chat-scroll"
        data={nodes}
        context={listContext}
        firstItemIndex={firstItemIndex}
        initialTopMostItemIndex={{ index: 'LAST', align: 'end' }}
        computeItemKey={computeNodeKey}
        itemContent={renderNode}
        followOutput={following ? followOutput : false}
        alignToBottom={space > 0}
        atBottomThreshold={SLACK}
        atBottomStateChange={onBottom}
        startReached={loadOlder}
        atTopStateChange={onAtTop}
        increaseViewportBy={{ top: 600, bottom: 600 }}
        scrollerRef={setScroller}
        totalListHeightChanged={onTotalHeight}
        rangeChanged={onRangeChanged}
        components={LIST_COMPONENTS}
      />
      </div>
      {/* A tela está solta: o rodapé da conversa continua andando lá embaixo.
          Some sozinho quando a rolagem volta ao fim — o botão é o atalho, não a
          única saída. */}
      {!visiting && !following && (
        <button className="chat-tofoot" data-testid="chat-tofoot"
                onClick={() => { follow(true); chatListRef.current?.scrollToIndex({ index: 'LAST', align: 'end' }) }}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
               strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 5v14" /><path d="m19 12-7 7-7-7" />
          </svg>
          {t('chat.toFoot')}
        </button>
      )}
      </div>
      {/* Arquivo aberto INLINE: dockado aqui (fora da rolagem do chat) para
          continuar visível enquanto o operador digita e a conversa anda. */}
      <InlineFileView localId={session.localId} />
      {/* De cima para baixo: o que o agente pediu e só anda com a resposta; o que parou a
          sessão; o que só informa; e, junto do campo, a fila das mensagens do operador. */}
      <ChatDock>
        {/* Pergunta do agente (AskUserQuestion), como o diálogo no terminal. Some sozinha
            quando o status chega sem ela. */}
        {session.pendingQuestion && session.status !== 'in_terminal' && (
          <QuestionPanel localId={session.localId} pending={session.pendingQuestion} from={from} />
        )}
        {/* Pedidos de licença: do mais antigo ao mais novo. Cópia antes do sort: a lista é
            estado do store. A key pelo requestId zera o estado do cartão (botões travados,
            motivo) a cada pedido novo. */}
        {session.status !== 'in_terminal' && [...session.pendingPermissions ?? []].sort((a, b) => a.createdAt - b.createdAt).map((p) => (
          <PermissionCard key={p.requestId} localId={session.localId} pending={p} from={from} />
        ))}
        {/* Pedidos deste terminal a outros que estão offline: "posso acordar?". */}
        <WakeRequestCards projectId={session.projectId} engine={engine} />
        {cardOwner && session.generation && <PrivateCards
          key={JSON.stringify([cardOwner,session.localId,session.generation])} session={session}/>}
        {cardOwner && <ChatLogin projectId={session.projectId} engine={engine} tabId={session.extraTab ? session.tabId : undefined} />}
        {/* Credencial expirada: sem isto a sessão só empilha erros de API e o
            operador precisa lembrar sozinho de rodar /login no terminal. */}
        <ReauthBanner localId={session.localId} expired={session.authExpired} />
        {/* Trabalho interrompido pelo reinício do Claudinei, do terminal desta aba. */}
        <InterruptedNotice projectId={session.projectId} engine={engine} />
        {/* Limite de uso que o terminal desta aba bateu. */}
        <UsageLimitNotice projectId={session.projectId} engine={engine} />
        {/* Quem respondeu não é o modelo escolhido. */}
        <ModelNotice session={session} />
        {/* Tarefas que este terminal delegou terminaram, com ele parado: Continuar/×. */}
        <TaskResultNotice projectId={session.projectId} engine={engine} />
        {/* Goal pausado ou no teto: o motivo, com Retomar/Encerrar (`/goal resume`/`stop`). */}
        <GoalNotice projectId={session.projectId} engine={engine} localId={session.localId} sessionStatus={session.status} />
        {/* Conversa cara de manter: passou de um limite de contexto em tokens. */}
        <ContextAlertBanner session={session} />
        {/* Avisos do plugin "You should know" do Claude, como no terminal. */}
        <HeadsUpBand localId={session.localId} />
        <DelegatedTasks id={session.localId}/>
        {/* Fila do operador do terminal: à vista também no Zen. */}
        <QueuePanel projectId={session.projectId} engine={engine} tabId={session.tabId} extraTab={session.extraTab} />
      </ChatDock>
      {session.status === 'in_terminal' ? (
        <div className="notice-info">
          <span aria-hidden="true">🖥️</span>
          <span style={{ flex: 1 }}>{t('chat.inTerminalNotice')}</span>
          <button className="ghost" onClick={() => openTerminal(session.localId)}>{t('chat.backToTerminal')}</button>
        </div>
      ) : (
        // key: remonta o input ao trocar de sessão — rascunho e anexos são estado
        // local do ChatInput e vazariam (e seriam enviados) para a sessão errada.
        <ChatInput key={session.localId} localId={session.localId} disabled={chatInputDisabled(session.status)} />
      )}
      {!visiting && editing?.localId === session.localId && (
        <EditFromHereDialog localId={editing.localId} target={editing.target} initialText={editing.text}
                            itemKey={editing.key} itemIndex={editing.index} onClose={() => setEditing(null)} />
      )}
      <PageFullscreenHost />
      {!visiting && undoPanel && <ChangesPanel localId={session.localId} focus={undoPanel} onClose={() => setUndoPanel(null)} onUndo={setUndoDialog} />}
      {!visiting && undoDialog && (
        <UndoDialog request={undoDialog} onClose={() => setUndoDialog(null)} onDone={() => {
          setUndoDialog(null)
          useUndoStore.getState().load(session.localId).catch((e) => console.warn('[undo] turnos não carregaram', e))
        }} />
      )}
    </div>
    <RightColumn projectId={session.projectId} engine={engine} localId={session.localId} sessionStatus={session.status} />
    </div>
  )
}

const none = () => null
export function useChatRenderer(nodes:ChatNode[],items:ChatItem[],session:SessionInfo|undefined,fromStart:boolean,
  release?:()=>void,pagesAt:(i:number)=>React.ReactNode=none,turnLinesAt:(i:number)=>React.ReactNode=none,
  visiting=false,editableIdx?:ReadonlySet<number>,handleEdit?:(text:string,key?:string)=>void) {
  const localId=session?.localId
  const endedAt = session?.status === 'working' ? parseStamp(session.turnEndedAt ?? '') : Infinity
  // As linhas de dia e a duração dos turnos, pelo ITEM e não pelo índice: logo
  // depois de entrar uma página no topo, a lista ainda desenha nós de antes dela,
  // com os índices velhos, e a linha de dia sairia na mensagem errada.
  const times = useMemo(() => {
    const { days, took } = timeline(nodes, items, endedAt, fromStart)
    return {
      days: new Map([...days].map(([n, at]) => [firstItemOf(nodes[n]), at])),
      took: new Map([...took].map(([i, ms]) => [items[i], ms])),
    }
  }, [nodes, items, endedAt, fromStart])

  return useCallback((_index: number, node: ChatNode) => {
    const first = node.kind === 'item' ? node.index : node.start
    const headerOnly = node.kind === 'steps' && node.open
    const day = headerOnly ? undefined : times.days.get(firstItemOf(node))
    const after = (index: number, item: ChatItem) => {
      const page = pagesAt(index)
      const line = !visiting && turnLinesAt(index)
      const took = node.kind === 'steps' && times.took.get(item)
      if (!page && !line && !took) return null
      return <Fragment key={index}>
        {took && <MessageTime at={item.at} took={took} />}
        {page}{line}
      </Fragment>
    }
    return (
      <div className="chat-entry" data-key={nodeKey(node)}>
        {!headerOnly && first === 0 && pagesAt(-1)}
        {!headerOnly && !visiting && first === 0 && turnLinesAt(-1)}
        {day !== undefined && <DayLine at={day} />}
        {node.kind === 'steps'
          ? <StepHeader row={node} release={release} localId={localId!} />
          : node.kind === 'group'
            ? <ActionGroup items={node.items} currentLocalId={localId!} />
            : <MessageBlock item={node.item} currentLocalId={localId!}
                            editable={!visiting && !!editableIdx?.has(node.index)} onEdit={handleEdit} took={times.took.get(node.item)} />}
        {!headerOnly && (node.kind === 'item' ? after(node.index, node.item)
          : node.items.map(({ index, item }) => after(index, item)))}
      </div>
    )
  }, [localId, editableIdx, handleEdit, turnLinesAt, pagesAt, times, visiting, release])

}

export function useVisibleRead(session:SessionInfo|undefined, panel:React.RefObject<HTMLElement|null>){
  const ws=useContext(WsContext)
  const id=session?.localId
  const split=useStore(s=>!!s.beside)
  const unseen=useStore(s=>!!id && split && !!s.unread[id])
  const pending=session?.status==='needs_attention' && !isBackgroundOnly(session)
  const sent=useRef<string>()
  useEffect(()=>{
    if(!pending)sent.current=undefined
    if(!id || (!pending&&!unseen)) return
    const read=()=>{
      if(document.hidden || !panel.current || getComputedStyle(panel.current).visibility==='hidden')return
      if(pending&&sent.current!==id){sent.current=id;ws?.send({type:'mark_read',localId:id})}
      if(unseen)useStore.setState(s=>s.unread[id]?{unread:{...s.unread,[id]:0}}:s)
    }
    read()
    document.addEventListener('visibilitychange',read)
    const main=panel.current?.closest('.main--split')
    const observer=main && new MutationObserver(read)
    if(main && observer)observer.observe(main,{attributes:true,attributeFilter:['class']})
    const resize=main && new ResizeObserver(read)
    if(main && resize)resize.observe(main)
    return ()=>{document.removeEventListener('visibilitychange',read);observer?.disconnect();resize?.disconnect()}
  },[id,pending,ws,split,unseen])
}
