import {useLoginSync} from './browser/loginState'
import {useSiteSync} from './browser/SiteRequests'
import { lazy, Loading } from './deferred'
import { QuestionNotice } from './components/QuestionPanel'
import {initialProjects, initialPanel} from './initialProjects'
import { reconcileQuestions } from './questionDrafts'
import {useWorkflowSync} from './workflowInbox'
import { usePrivateSync } from './privateState'
import { Suspense, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { closeSplit, focusedId, useStore } from './store'
import { fetchMe } from './api'
import { syncPrefs } from './prefsSync'
import { applyUndoWsMessage } from './undo/undoStore'
import { applyPagesWsMessage } from './pages/pagesStore'
import { connectWs } from './ws'
import { WsContext } from './wsContext'
import { applySideMessage, useSideStore } from './branch/sideStore'
import { applyBrowserMessage, useBrowserTabsSync, useBrowserStore } from './browser/browserStore'
import { useBrowserShortcut } from './browser/useBrowserShortcut'
import { Sidebar } from './components/Sidebar'
import { SidebarResizer } from './components/SidebarResizer'
import { observeAway } from './away'
import { Dashboard } from './components/Dashboard'
import { openPanel, usePlace } from './decisionFlow'
import { ChatView } from './components/ChatView'
const BoardPanel = lazy(() => import('./components/BoardPanel').then(m => ({default:m.BoardPanel})))
import { ExecutorReturn, useExecutorVisit } from './components/ExecutorLink'
const TasksPanel = lazy(() => import('./components/TasksPanel').then(m => ({default:m.TasksPanel})))
import { AuthScreen } from './components/AuthScreen'
import { OrphanActions } from './components/OrphanActions'
import { FileOpenMenu } from './components/FileOpenMenu'
import { ExternalLinkConfirm } from './components/ExternalLinkConfirm'
import { MobileTopbar } from './components/MobileTopbar'
import { UndoToast } from './components/UndoToast'
import { initNotifications } from './notifications'
import { installIndicatorMotion } from './indicatorMotion'
import { useAccessHours } from './useAccessHours'
import { useEngineCatalog } from './useEngineCatalog'
import { useTerminalStatesSync } from './useTerminalStatesSync'
import { useUsageShortcut } from './useUsageShortcut'
import { useTriageSync } from './useTriageSync'
import { useZenShortcut } from './useZenShortcut'
import { useShortcutLabel } from './shortcuts/active'
import { AccessLocked } from './components/AccessLocked'
import './access-hours.css'

/**
 * O que não pertence ao carregamento inicial.
 *
 * O bundle era um arquivo só de 1,38 MB, e 45% dele eram bibliotecas que a tela
 * de login nunca usa: o xterm (terminal e Actions), o seletor de emoji, e as
 * telas que só abrem por clique. Cada uma vira um chunk que baixa na primeira
 * vez que é preciso. Em localhost a diferença é nula; em acesso remoto por rede
 * lenta é a diferença entre 1 e 3 segundos até a tela responder.
 */
const RaceView = lazy(() => import('./components/RaceView'))
const SchedulesView = lazy(() => import('./components/SchedulesView').then((m) => ({ default: m.SchedulesView })))
const TerminalView = lazy(() => import('./components/TerminalView').then((m) => ({ default: m.TerminalView })))
const ActionRunModal = lazy(() => import('./components/ActionRunModal').then((m) => ({ default: m.ActionRunModal })))
const FileViewerModal = lazy(() => import('./components/FileViewerModal').then((m) => ({ default: m.FileViewerModal })))
const UsagePage = lazy(() => import('./components/UsagePage').then((m) => ({ default: m.UsagePage })))

/**
 * Os modais são renderizados SEMPRE (devolvem null quando inativos), então um
 * lazy puro baixaria o chunk no mount do App e não ganharia nada. Estes portões
 * só montam o componente quando há o que mostrar — é aí que o xterm baixa.
 */
function ActionRunsGate() {
  const temRuns = useStore((s) => s.actionRuns.length > 0)
  return temRuns ? <Suspense fallback={<Loading />}><ActionRunModal /></Suspense> : null
}
function FileViewerGate() {
  const aberto = useStore((s) => !!s.fileViewer)
  return aberto ? <Suspense fallback={<Loading />}><FileViewerModal closeLoad={useStore.getState().closeFile} /></Suspense> : null
}

/**
 * O atalho e a saída do modo Zen. Só monta com o app liberado: na tela de login o
 * atalho do Zen não tem moldura para esconder. O botão é estático (sem animação: a
 * interface precisa andar sem GPU) e serve a quem não lembra a tecla e ao celular.
 */
function ZenControls() {
  const { t } = useTranslation()
  useZenShortcut()
  const atalho = useShortcutLabel('view.zen')
  const zen = useStore((s) => s.zen)
  const toggleZen = useStore((s) => s.toggleZen)
  if (!zen) return null
  return (
    <button type="button" className="ghost zen-exit" title={atalho === null ? t('zen.hintNoKey') : t('zen.hint', { combo: atalho })} onClick={toggleZen}>
      {t('zen.exit')}
    </button>
  )
}

const ParallelChat = lazy(() => import('./components/ParallelChat'))

export default function App({initialAuth}: { initialAuth?: Promise<Awaited<ReturnType<typeof fetchMe>> | null> } = {}) {
  const { t } = useTranslation()
  const beside = useStore(s => s.beside)
  const view = useStore((s) => s.view)
  const schedulesProjectId = useStore((s) => s.schedulesProjectId)
  const raceProjectId = useStore((s) => s.raceProjectId)
  const authStatus = useStore((s) => s.authStatus)
  // Zen esconde a moldura (lateral, topbar do celular, cabeçalho do chat e coluna
  // do acompanhamento); a conversa, os avisos e o campo ficam.
  const zen = useStore((s) => s.zen)
  const setAuth = useStore((s) => s.setAuth)
  usePrivateSync(true)
  useWorkflowSync()
  useSiteSync()
  useLoginSync()
  const awayUser = useStore(s => s.me?.id ?? 0)
  useEffect(() => { if (authStatus === 'ready') return observeAway(awayUser) }, [authStatus, awayUser])
  useAccessHours()
  useEngineCatalog(authStatus === 'ready')
  useTerminalStatesSync()
  // Ctrl+U só para administrador: a página lê o uso de todos (a rota dá 403 aos demais).
  // Mesma regra da lateral para o cartão Uso: sem `me` (sem login) vale como administrador.
  const isAdmin = useStore((s) => !s.me || s.me.isAdmin !== false)
  useUsageShortcut(authStatus === 'ready' && isAdmin)
  useTriageSync()
  // O navegador embutido: as abas abertas (ao entrar e a cada reconexão) e o Alt+B.
  useBrowserTabsSync()
  useBrowserShortcut()

  useEffect(() => installIndicatorMotion(), [])

  useEffect(() => {
    const syncVisibility = () => { document.documentElement.dataset.pageHidden = String(document.hidden) }
    syncVisibility()
    document.addEventListener('visibilitychange', syncVisibility)
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility)
      delete document.documentElement.dataset.pageHidden
    }
  }, [])

  // Gate de boot: /me decide setup (0 usuários) × login × app liberado.
  useEffect(() => {
    const auth = initialAuth ?? fetchMe()
    auth.then((me) => me ? setAuth(me.setupRequired ? 'setup' : 'ready', me.setupRequired ? null : me) : setAuth('login'))
      .catch(() => setAuth('login'))
  }, [])

  // Sessão expirou/revogada no meio do uso → volta ao login.
  useEffect(() => {
    const onUnauthorized = () => setAuth('login', null)
    window.addEventListener('claudinei:unauthorized', onUnauthorized)
    return () => window.removeEventListener('claudinei:unauthorized', onUnauthorized)
  }, [])

  // O WS é criado DENTRO do efeito (não no inicializador do useState): assim o
  // ciclo mount→cleanup→mount do StrictMode cria→fecha→cria UMA única conexão
  // viva. Criá-lo no useState fazia o cleanup fechar o socket usado para ENVIAR
  // enquanto um socket órfão seguia recebendo — o chat recebia mas não enviava.
  // Só conecta quando autenticado ('ready'): antes disso o handshake levaria 401.
  const [ws, setWs] = useState<ReturnType<typeof connectWs>>()
  useEffect(() => {
    if (authStatus !== 'ready') return
    let live = true
    const client = connectWs(
      // A aba do navegador (browser/browserStore.ts) e a conversa lateral (branch/sideStore.ts)
      // têm store próprio: o que é deles não segue.
      (msg) => {
        if (!live || applyBrowserMessage(msg) || applySideMessage(msg)) return
        if(msg.type==='browser_access'||msg.type==='sessions_snapshot')window.dispatchEvent(new Event('browser_access'))
        if(msg.type==='browser_access')return
        if (msg.type === 'private_changed' || msg.type === 'sessions_snapshot')
          window.dispatchEvent(new Event('claudinei:private'))
        if(msg.type === 'private_changed') return
        useStore.getState().applyWsMessage(msg)
        if (msg.type === 'sessions_snapshot') reconcileQuestions(true)
        applyUndoWsMessage(msg)
        applyPagesWsMessage(msg)
      },
      // RE-conexão: eventos perdidos na queda não são reenviados pelo servidor —
      // invalida os históricos carregados (o ChatView rebusca) e limpa streaming órfão.
      () => useStore.getState().resyncOnReconnect(),
    )
    setWs(client)
    return () => {
      live = false
      client.close()
      setWs(undefined)
      useSideStore.setState(useSideStore.getInitialState())
      useBrowserStore.setState(useBrowserStore.getInitialState())
    }
  }, [authStatus, awayUser])

  useEffect(() => {
    if (authStatus !== 'ready') return
    let live = true
    const read = initialPanel(useStore.getState().me?.isAdmin === true)
    initialProjects(read('projects'),()=>live).catch(() => {})
    read('groups').then((groups) => { if (live) useStore.getState().setGroups(groups) }).catch(() => {})
    read('sectors').then((sectors) => { if (live) useStore.getState().setSectors(sectors) }).catch(() => {})
    // Lista enxuta de agendamentos: é ela que acende o ⏱ nos cartões da sidebar.
    read('schedules').then((s) => { if (live) useStore.getState().setSchedules(s) }).catch(() => {})
    // Reconcilia aparência e atalhos com o servidor: se ele discordar do cache, ele vence.
    // Rede fora já é tratada lá dentro; o que chega aqui é defeito (resposta 200 mal
    // formada, erro ao aplicar) — vai para o console em vez de virar rejeição solta.
    syncPrefs().catch((err) => console.error('[prefs] falha ao aplicar as preferências do servidor', err))
    // Pré-carrega a lista de slash commands (persistida no backend) para o
    // autocomplete do chat mostrar tudo já no primeiro `/`, sem esperar a 1ª msg.
    read('slash-commands').then((cmds) => { if (live) useStore.getState().setSlashCommands(cmds) }).catch(() => {})
    // Faixas do aviso de contexto; sem rede (ou resposta sem `steps`), o padrão do store passa a valer.
    read('context-alert')
      .then((l) => { if (live) useStore.getState().setContextAlert(Array.isArray(l?.steps) ? l : useStore.getState().contextAlert) })
      .catch(() => { if (live) useStore.getState().setContextAlert(useStore.getState().contextAlert) })
    return () => { live = false }
  }, [authStatus, awayUser])

  useEffect(() => {
    const once = () => { initNotifications(); window.removeEventListener('click', once) }
    window.addEventListener('click', once)
    return () => window.removeEventListener('click', once)
  }, [])

  // O título pertence ao navegador. Atualizá-lo não precisa renderizar
  // a árvore inteira do App quando chegam mensagens em outros terminais.
  useEffect(() => {
    const update = (unread: Record<string, number>) => {
      const total = Object.values(unread).reduce((a, b) => a + b, 0)
      const title = total > 0 ? `(${total}) Claudinei` : 'Claudinei'
      if (document.title !== title) document.title = title
    }
    update(useStore.getState().unread)
    return useStore.subscribe((s, prev) => {
      if (s.unread !== prev.unread) update(s.unread)
    })
  }, [])

  // Gaveta mobile: navegar (trocar de visão/sessão) fecha; Esc fecha.
  const [navOpen, setNavOpen] = useState(false)
  useEffect(()=>{
    const hide=()=>setNavOpen(false)
    window.addEventListener('claudinei:open-result',hide)
    return ()=>window.removeEventListener('claudinei:open-result',hide)
  },[])
  const fromTasks=useStore(s=>!!s.executorPanel?.fromTasks)
  const visiting=useExecutorVisit(s=>!!s.visit)||fromTasks
  const activeLocalId = useStore((s) => s.activeLocalId)
  // Na tela dividida, a do lado selecionado: é a que o celular mostra.
  const focused = useStore(focusedId)
  // Conversa aberta pelo painel: voltar é voltar a ele, no mesmo ponto.
  const fromPanel = usePlace((p) => !!p.from && p.from === activeLocalId)
  // Entrar ou sair do Zen também fecha: a gaveta não reaparece aberta ao sair.
  useEffect(() => { setNavOpen(false) }, [view, activeLocalId, focused, zen, raceProjectId, schedulesProjectId])
  useEffect(() => {
    if (!navOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setNavOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navOpen])
  // Título de contexto da topbar: nome do projeto na visão de chat/terminal, senão a visão.
  const topbarTitle = useStore((s) => {
    if ((s.view === 'chat' || s.view === 'terminal') && s.activeLocalId) {
      const session = s.sessions[focusedId(s)!]
      return s.projects.find((p) => p.id === session?.projectId)?.name ?? 'Claudinei'
    }
    if (s.view === 'schedules') return t('schedules.open')
    if (s.view === 'board') return t('sidebar.board')
    if (s.view === 'tasks') return t('sidebar.tasks')
    if (s.view === 'race') return t('race.title')
    if (s.view === 'usage') return t('usagePage.title')
    return t('sidebar.overview')
  })

  if (authStatus === 'loading') return null
  if (authStatus === 'locked') return <AccessLocked />
  if (authStatus === 'setup' || authStatus === 'login') {
    return <AuthScreen mode={authStatus} onDone={(me) => setAuth('ready', me)} />
  }

  return (
    <WsContext.Provider value={ws ?? null}>
      {/* Zen esconde a moldura por CSS (`.app.zen`), sem desmontá-la: um modal aberto
          a partir da lateral (Aparência, Novo terminal…) ou um campo meio preenchido
          nela sobrevivem à combinação do Zen, e o "cancelar" deles continua sendo o
          único jeito de desfazer uma prévia. */}
      <div className={`app ${navOpen ? 'nav-open' : ''} ${zen ? 'zen' : ''}`}>
        {/* Nas visões de detalhe (conversa e terminal) o ☰ vira "voltar", e voltar
            é trazer a lista de terminais — que no celular É a gaveta. */}
        <MobileTopbar
          open={navOpen}
          onToggle={() => setNavOpen((o) => !o)}
          title={topbarTitle}
          level={view === 'race' ? 1 : 2}
          onBack={view === 'chat' || view === 'terminal' ? () => fromPanel ? openPanel() : setNavOpen(true) : undefined}
        />
        <Sidebar />
        <SidebarResizer />
        {navOpen && <div className="mobile-backdrop" onClick={() => setNavOpen(false)} />}
        <div className="main">
          {view === 'dashboard' && <Dashboard />}
          <ExecutorReturn/>
          {view === 'chat' && <ChatView />}
          {view === 'chat' && beside && <Suspense fallback={<Loading />}><ParallelChat closeLoad={closeSplit} id={beside} /></Suspense>}
          {view === 'board' && <Suspense fallback={<Loading />}><BoardPanel /></Suspense>}
          {(view==='tasks'||visiting) && <div style={{display:view==='tasks'?'contents':'none'}}><Suspense fallback={<Loading />}><TasksPanel /></Suspense></div>}
          {view === 'race' && <Suspense fallback={<Loading />}><RaceView key={raceProjectId} projectId={raceProjectId} /></Suspense>}
          {view === 'schedules' && <Suspense fallback={<Loading />}><SchedulesView key={schedulesProjectId} /></Suspense>}
          {view === 'terminal' && <Suspense fallback={<Loading />}><TerminalView /></Suspense>}
          {view === 'usage' && <Suspense fallback={<Loading />}><UsagePage /></Suspense>}
        </div>
        <ActionRunsGate />
        <OrphanActions />
        <FileViewerGate />
        <FileOpenMenu />
        <ExternalLinkConfirm />
        <UndoToast />
        <QuestionNotice />
        <ZenControls />
      </div>
    </WsContext.Provider>
  )
}
