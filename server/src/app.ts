import { registerFinance } from './finance.js'
import { registerWorkflows } from './workflows.js'
import { registerCards } from './private-card.js'
import { registerQuestions } from './routes/questions.js'
import { registerTerminalSearch } from './routes/terminal-search.js'
import { checkSelection, installedEngine } from './engine/selection.js'
import { enginesOf } from './terminal-engines.js'
import { registerGuidance } from './routes/guidance.js'
import { registerRemote } from './remote.js'
import Fastify, { type FastifyInstance } from 'fastify'
import websocket from '@fastify/websocket'
import type { Config } from './config.js'
import type { Db } from './db.js'
import type { SessionManager } from './claude/manager.js'
import type { WsHub } from './routes/ws.js'
import type { TerminalManager } from './terminal/manager.js'
import type { UsageService } from './usage.js'
import type { EngineUsageService } from './engine-usage.js'
import type { UsageIndexer } from './usage-index/indexer.js'
import type { AuthService } from './auth/index.js'
import { registerAuth, registerSecurityHeaders } from './auth/plugin.js'
import { registerAuthRoutes } from './auth/routes.js'
import { registerProjectRoutes } from './routes/projects.js'
import { registerSessionRoutes } from './routes/sessions.js'
import { registerHistorySearchRoutes } from './routes/history-search.js'
import { registerRaces } from './routes/races.js'
import { registerEngineRoutes } from './routes/engines.js'
import { createAnswering } from './delegate/answering.js'
import { registerHermesRoutes } from './routes/hermes.js'
import { registerProgressRoutes } from './routes/progress.js'
import { createProgressStore } from './progress.js'
import { registerOperatorMarksRoutes } from './routes/operator-marks.js'
import { createMarksService } from './operator-marks.js'
import { registerOrchestratorRoutes, type OrchestratorHooks } from './routes/orchestrator.js'
import { registerFsRoutes } from './routes/fs.js'
import { registerGroupRoutes } from './routes/groups.js'
import { registerFileRoutes } from './routes/files.js'
import { createProjectsService } from './projects.js'
import { registerTerminalRoutes } from './routes/terminal.js'
import { registerUploadRoutes } from './routes/uploads.js'
import { registerTranscribeRoutes, type TranscribeDeps } from './routes/transcribe.js'
import { registerUsageRoutes } from './routes/usage.js'
import { registerUsageReportRoutes } from './routes/usage-report.js'
import { registerPluginRoutes } from './routes/plugins.js'
import { registerScheduleRoutes } from './routes/schedules.js'
import { registerPrefsRoutes } from './routes/prefs.js'
import { registerVocabularyRoutes } from './routes/dictation-vocabulary.js'
import { registerTriageRoutes } from './routes/triage.js'
import { createTriageStore } from './triage/store.js'
import { createTriageWaker, type TriageWaker } from './triage/wake.js'
import { registerLocalAppRoutes, type LocalAppsRouteDeps } from './routes/local-apps.js'
import { registerIconRoutes } from './routes/icons.js'
import { registerPhotos } from './icons/photo.js'
import { registerActionRoutes } from './routes/actions.js'
import { createActionsStore } from './actions.js'
import { createIconService } from './icons/service.js'
import type { IconifyDeps } from './icons/iconify.js'
import { createPrefsService } from './prefs.js'
import { createSettingsService } from './settings.js'
import { createSchedulesStore } from './schedules/store.js'
import { createScheduler, UNDO_HELD_TEXT, type Scheduler } from './schedules/scheduler.js'
import { registerStatic } from './static.js'
import { registerTerminalStateRoutes } from './routes/terminals.js'
import { createTerminalStateStore } from './restart/terminal-state.js'
import { createRestartService, type RestartService } from './restart/boot.js'
import { createUsageLimitService, type UsageLimitService } from './limit/usage-limit.js'
import { createOperatorQueueService, createOperatorQueueStore, type OperatorQueueService } from './queue/operator-queue.js'
import { createNextSend, holdsForNotice, holdsForSchedule, type NextSend } from './queue/next-send.js'
import { registerOperatorQueueRoutes } from './routes/operator-queue.js'
import { isExtra, migrated, tabDirectory } from './tabs/store.js'
import { createTaskWake, type TaskWake } from './delegate/task-wake.js'
import { createWakeOffline, type WakeOffline } from './delegate/wake-offline.js'
import { createCopyNotices } from './delegate/copy-notice.js'
import { createGoalService, type GoalService } from './goal/goal.js'
import { getEngine } from './engine/index.js'
import { createBranchService, type BranchService, type SideTestDeps } from './branch/service.js'
import { registerBranchRoutes } from './routes/branch.js'
import { createUndo, type Undo } from './undo/index.js'
import { registerReviews } from './routes/reviews.js'
import { registerUndoRoutes } from './routes/undo.js'
import { createPagesService, registerPageRoutes, type PagesService } from './pages/service.js'
import { readNetwork } from './pages/settings.js'
import type { BrowserHost } from './browser/host.js'
import { createBrowserFeature, type BrowserFeature } from './browser/feature.js'
import { registerLocalServerRoutes } from './local-servers/routes.js'

export interface AppDeps {
  config: Config
  db: Db
  manager: SessionManager
  wsHub?: WsHub
  terminalManager?: TerminalManager
  speech?: TranscribeDeps['speech']
  raceUsage?: import('./race/quota.js').RaceUsage
  usage?: Pick<UsageService, 'getLimits'>
  /** Limites de plano de outros provedores (Kimi) — misturados na mesma lista do /api/usage. */
  extraUsage?: Array<Pick<UsageService, 'getLimits'>>
  /** Acumulador de tokens por engine (Codex etc.) exposto ao lado dos limites de plano em /api/usage. */
  engineUsage?: Pick<EngineUsageService, 'all'> & Partial<Pick<EngineUsageService, 'record'>>
  /**
   * Indexador dos históricos locais (Claude e Codex): a rota do relatório só lê o `status()`
   * dele. Ausente (testes) → a rota continua lá, com o índice dado como parado.
   */
  usageIndexer?: Pick<UsageIndexer, 'status'> & Partial<Pick<UsageIndexer, 'audit'|'lastComplete'>>
  /** Navegador do 16 (o Chromium do serviço); o 15 usa `withIsolatedPage`. */
  browserHost?: BrowserHost
  /** Recebe o navegador embutido montado (com `browserHost`): index.ts o chama na revogação. */
  onBrowserReady?: (browser: BrowserFeature) => void
  /** Caminho absoluto de web/dist (SPA buildado). Se ausente, o static não é registrado. */
  webDist?: string
  /**
   * Callback setter: chamado com os ganchos do orchestrator (`drain`,
   * `reattach`, `failInterrupted`) assim que a rota é registrada. O manager é
   * construído em index.ts ANTES do buildApp (precisa existir para as demais
   * rotas), então não há como
   * passar `drain` a ele por deps na criação — em vez disso index.ts guarda
   * uma referência mutável e a preenche aqui, conectando
   * manager.onSessionAvailable → drain sem inverter a ordem de construção.
   */
  onOrchestratorReady?: (orchestrator: OrchestratorHooks) => void
  /** Auth multi-usuário. Ausente (testes legados) = sem auth: comportamento aberto de sempre. */
  auth?: AuthService
  /** --insecure da CLI: pré-setup, libera também IPs não-loopback (rede confiável, por conta e risco). */
  insecure?: boolean
  /** --behind-proxy: há um reverse proxy na frente, então loopback não é mais prova de "dono na máquina". */
  behindProxy?: boolean
  /** Certificado/chave já lidos (ver tls.ts). Presente = o servidor fala HTTPS. */
  https?: { cert: Buffer; key: Buffer }
  /**
   * A conexão do navegador é HTTPS? Decide `Secure` no cookie e o HSTS.
   *
   * Segue o TRANSPORTE, não a topologia: vale tanto para TLS nativo (`https`
   * aqui) quanto para TLS terminado num proxy (`behindProxy`). Marcar `Secure`
   * em HTTP puro quebraria o login — o navegador não devolveria o cookie.
   */
  secureTransport?: boolean
  /** Pós revoke-all: derruba todos os WS. */
  onRevokeAll?: () => void
  /** Tokens/permissões de um usuário mudaram: derruba os WS dele. */
  onUserInvalidated?: (userId: number) => void
  /** Abrir pasta/editor/terminal do host. Injetável para o teste não abrir janelas. */
  localApps?: Omit<LocalAppsRouteDeps, 'projects' | 'settings'>
  /** Recebe o agendador assim que ele nasce, para index.ts pará-lo no shutdown. */
  onSchedulerReady?: (scheduler: Scheduler) => void
  /** Acervo de ícones (Iconify). Injetável para o teste não falar com a internet. */
  iconify?: IconifyDeps
  /**
   * Recebe o serviço do reinício assim que ele nasce. Mesmo motivo do
   * `onOrchestratorReady`: o manager já existe, e os ganchos dele
   * (`onTurnResult`, `onOperatorMessage`) leem uma referência que index.ts
   * preenche aqui. index.ts também roda a subida (`boot`) depois do listen.
   */
  onRestartReady?: (restart: RestartService) => void
  /** Restaura o pareamento só depois que os terminais da subida já estiverem disponíveis. */
  onRemoteReady?: (restore: () => void) => void
  /**
   * Recebe o despertador da triagem assim que ele nasce. Mesmo motivo do
   * `onRestartReady`: o gancho `onNeedsOperator` do manager lê uma referência
   * que index.ts preenche aqui.
   */
  onTriageWakerReady?: (waker: TriageWaker) => void
  /**
   * Recebe o serviço do limite de uso, pelo mesmo motivo do `onRestartReady`:
   * os ganchos do manager (`onUsageLimit`, `onTurnResult`, `onOperatorMessage`)
   * leem a referência que index.ts preenche aqui. index.ts roda a subida dele
   * (`boot`) depois da do reinício e o desliga (`dispose`) no encerramento.
   */
  onLimitReady?: (limit: UsageLimitService) => void
  /**
   * Recebe o árbitro do próximo envio, pelo mesmo motivo do `onOrchestratorReady`:
   * o `onSessionAvailable` do manager (com a sessão que ficou livre) lê a
   * referência que index.ts preenche aqui. A integração registra nele os lugares
   * 4 e 6 (`register`).
   */
  onNextSendReady?: (nextSend: NextSend) => void
  /**
   * Recebe a fila do operador: os ganchos `onTurnResult` e `onSessionDied` do
   * manager leem a referência que index.ts preenche aqui (a fila pausa no erro,
   * na interrupção pelo operador e na morte da sessão; o limite de uso não
   * pausa, quem segura a fila é o aviso do limite).
   */
  onQueueReady?: (queue: OperatorQueueService) => void
  /**
   * Recebe o aviso de resultado de tarefa delegada (lugar 4 do árbitro), pelo
   * mesmo motivo do `onRestartReady`: o fim de turno do manager lê a referência
   * que index.ts preenche aqui, e a subida dele (`boot`) roda depois do listen.
   */
  onTaskWakeReady?: (taskWake: TaskWake) => void
  /**
   * Recebe o serviço do cartão do terminal offline: o `onPresenceChanged` do
   * manager lê a referência que index.ts preenche aqui.
   */
  onWakeOfflineReady?: (wakeOffline: WakeOffline) => void
  /**
   * Recebe o serviço do goal (lugar 6 do árbitro): o fim de turno, a mensagem
   * do operador e o `/goal` interceptado no manager leem a referência que
   * index.ts preenche aqui.
   */
  onGoalReady?: (goal: GoalService) => void
  /**
   * Recebe o serviço de ramificar a conversa (a lateral), pelo mesmo motivo do
   * `onRestartReady`: o fim da sessão principal no manager fecha a lateral pela
   * referência que index.ts preenche aqui. index.ts roda a limpeza da subida
   * (`bootCleanup`) depois do listen e o `dispose` no encerramento.
   */
  onBranchReady?: (branch: BranchService) => void
  /** Sessões e corte da lateral. Injetável para o teste não abrir as CLIs nem ler o storage real. */
  branchTest?: SideTestDeps
  /**
   * Recebe o conjunto do desfazer turno: o `turnObserver` do manager lê a
   * referência que index.ts preenche aqui, e a subida dele (`boot`) roda depois
   * do listen, antes de religar as sessões.
   */
  onUndoReady?: (undo: Undo) => void
  /**
   * Varre a pasta das páginas na subida (index.ts). Fora do serviço (testes,
   * ensaio com outro banco), a pasta padrão é a do serviço instalado, e a
   * varredura apagaria as páginas dele por não ter as linhas.
   */
  sweepPages?: boolean
}

/**
 * Teto de uma mensagem recebida por WebSocket (/ws, /ws/terminal, /ws/browser).
 * Sem ele valia o padrão do `ws`, 100 MiB, que o servidor junta inteiro na
 * memória antes de olhar. As maiores mensagens legítimas:
 * - colar no terminal: o xterm manda o texto colado num frame só (bytes crus);
 * - send_message do chat: o texto vai em JSON, e os anexos sobem antes por
 *   HTTP (/api/uploads) — no frame só entra o caminho. Um texto de 8 MiB já
 *   passa de qualquer contexto de modelo (~4 MB de texto num 1M tokens), com
 *   folga para o escape do JSON;
 * - navegador: teclas, cliques e `text` em pedaços de até 10 000 caracteres.
 * Acima do teto o `ws` fecha a conexão com 1009 (mensagem grande demais); o
 * cliente reconecta e não reenvia o frame (a fila do /ws só guarda o que foi
 * mandado com a conexão caída).
 */
export const WS_MAX_PAYLOAD = 8 * 1024 * 1024

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  // Respostas visuais: nasce depois do desfazer (o turno aberto vem dele).
  let pages: PagesService | undefined
  // O cartão do terminal offline nasce com o aviso de resultado; a exclusão de
  // terminal, a fila de pedidos e os estados publicados o atualizam pela referência.
  let wakeOffline: WakeOffline | undefined
  // O Fastify decide entre http e https no CONSTRUTOR, e tipa o servidor de forma
  // diferente em cada caso — daí os dois ramos e o cast. A API que usamos daqui
  // para baixo é idêntica nos dois (rotas, hooks, listen, server.address()).
  const app = (deps.https
    ? Fastify({ logger: false, https: deps.https })
    : Fastify({ logger: false })) as unknown as FastifyInstance
  await app.register(websocket, { options: { maxPayload: WS_MAX_PAYLOAD } })
  // FORA do `if (deps.auth)`: a decoração precisa existir mesmo sem auth
  // configurada (modo pré-setup). Dentro, `req.behindProxy` ficava undefined e
  // `isTrustedLocal` voltava a valer como `isLocalRequest` — o que reabria o
  // `!comando` e as rotas de host para quem chegasse pelo proxy.
  app.decorateRequest('behindProxy', !!deps.behindProxy)
  const seguro = deps.secureTransport ?? (!!deps.https || !!deps.behindProxy)
  registerSecurityHeaders(app, seguro)
  if (deps.auth) {
    await registerAuth(app, { auth: deps.auth, insecure: deps.insecure, behindProxy: deps.behindProxy, secureTransport: seguro })
    registerAuthRoutes(app, { auth: deps.auth, onRevokeAll: deps.onRevokeAll, onUserInvalidated: deps.onUserInvalidated, secureTransport: seguro })
    registerRemote(app, deps.auth, deps.manager, createProjectsService(deps.db), deps.config.remoteOrigin,
      deps.config.remoteTunnel, deps.webDist, deps.config.dbPath, deps.config.remoteOwner, createSettingsService(deps.db),
      deps.speech && { speech: deps.speech, uploadsDir: deps.config.uploadsDir }, deps.onRemoteReady,
      registerQuestions(app,deps.manager,deps.config.uploadsDir,deps.auth),
      tab=>tab && isExtra(deps.db,tab)?extra(tab).queue:queue,()=>workflows)
  }

  const isAdmin=(id:number)=>!!deps.auth?.users.get(id)?.isAdmin
  const cardVault=registerCards(app,{db:deps.db,projectPaths:()=>createProjectsService(deps.db).list().map(p=>p.path),lookup:id=>deps.manager.get(id),auth:()=>!!deps.auth?.users.count(),projectPath:id=>createProjectsService(deps.db).get(id)?.path,sessions:()=>deps.manager.list(),secure:seguro,isAdmin,broadcast:deps.wsHub?.broadcast})
  if (!deps.auth) registerQuestions(app,deps.manager,deps.config.uploadsDir)
  app.get('/api/health', async () => ({ ok: true }))
  const triage = createTriageStore(deps.db)
  const races = registerRaces(app, {
    usage: deps.raceUsage,
    terminalManager: deps.terminalManager,
    db: deps.db,
    record: (engine, tokens) => deps.engineUsage?.record?.(engine, tokens),
    beforeApply(projectId) {
      if (deps.manager.isShuttingDown() || deps.manager.list().some(s => s.projectId === projectId &&
          (s.status === 'working' || s.status === 'in_terminal' || s.pendingQuestion || s.pendingPermissions?.length ||
           s.backgroundOnly || s.compactingSince || undo.holds(projectId, s.engine)))) {
        throw new Error('Aguarde o projeto de origem ficar livre para aplicar a solução.')
      }
    },
  })
  const onTabsChanged = (projectId:number) => deps.wsHub?.broadcast({type:'terminal_tabs',projectId,
    tabs:tabDirectory(deps.db,id=>id===projectId)[projectId] ?? [],
    engines:enginesOf(deps.db,projectId)})
  registerProjectRoutes(app, { onTabsChanged,
    hasRace: races.busy,
    db: deps.db, manager: deps.manager, terminalManager: deps.terminalManager, scratchDir: deps.config.scratchDir,
    triage, broadcast: deps.wsHub?.broadcast,
    onRemoving: (projectId) => pages?.removeProject(projectId),
    // Todos: o que o terminal excluído pediu ou devia a outros também sai do cartão deles.
    onRemoved: id => { deps.browserHost?.profiles?.remove(id); wakeOffline?.refresh() },
  })
  registerTriageRoutes(app, { store: triage, db: deps.db, broadcast: deps.wsHub?.broadcast })
  const triageWaker = createTriageWaker({ store: triage, broadcast: (m) => deps.wsHub?.broadcast(m) })
  deps.onTriageWakerReady?.(triageWaker)
  // O terminal que o operador (ou a subida do serviço) põe de pé recebe o que
  // espera por ele, na ordem do árbitro. O Claude revivido fica em `starting` até a
  // 1ª mensagem e nunca daria o "livre" sozinho. Só nesses pontos, e não em toda
  // sessão que nasce: agendamento, ramificar, troca de motor, desfazer e retomada
  // mandam a própria mensagem logo depois, e um pedido entregue antes tomaria o turno.
  const onStarted = (projectId: number, engine: string, tabId?: string): void => {
    setImmediate(() => {
      // Erro aqui seria uma exceção sem dono (derruba o processo): só no log.
      try { (tabId ? extra(tabId).next : nextSendRef)?.poke(projectId, engine) } catch (err) { console.error('[próximo envio] cutucar o terminal que subiu falhou', err) }
    })
  }
  registerSessionRoutes(app, { ...deps, onTabsChanged, onStarted, async onRemoved(projectId,engine,tabId) {
    deps.wsHub?.broadcast({type:'schedules_changed',projectId})
    extras.delete(tabId)
    orchestrator.removed?.(projectId,tabId)
    await Promise.all([
      deps.browserHost?.closeTab({projectId,engine,tabId}),
      branchRef?.side.close(projectId,engine,{tabId}),
      Promise.resolve().then(()=>progressStore.clear(projectId,engine,tabId)),
    ])
  } })
  registerTerminalSearch(app,deps.db)
  registerHistorySearchRoutes(app, { db: deps.db, manager: deps.manager })
  registerEngineRoutes(app)
  // O aviso de resultado e o goal nascem com o reinício, mais abaixo; as rotas
  // do Hermes (goal_done) e o orchestrator (fim de tarefa) leem as referências.
  let taskWake: TaskWake | undefined
  let goal: GoalService | undefined
  const extras = new Map<string,ReturnType<typeof createExtras>>()
  function extra(tabId:string) {
    const found=extras.get(tabId)
    if (found) return found
    const created=createExtras(tabId)
    extras.set(tabId,created)
    return created
  }
  // O estado dos terminais (aviso do reinício, limite de uso) nasce antes do
  // Hermes e do orchestrator: com aviso aberto, nem a fila, nem as tarefas de
  // outros agentes, nem as perguntas (ask_agent), nem os agendamentos chegam ao
  // terminal. O encerramento do serviço segura também: entregar agora mandaria
  // a mensagem a um processo que vai ser derrubado.
  const terminalState = createTerminalStateStore(deps.db)
  // O desfazer turno: a escrita de um desfazer segura o terminal (o árbitro não
  // entrega nada no repositório) e, no fim, cutuca o árbitro dos terminais dele.
  let nextSendRef: NextSend | undefined
  // A lateral nasce depois (com o ramificar): o desfazer a lê pela referência.
  let branchRef: BranchService | undefined
  const undo = createUndo({
    db: deps.db, manager: deps.manager, projects: createProjectsService(deps.db),
    broadcast: (m) => deps.wsHub?.broadcast(m),
    poke: (projectId, engine, tabId) => (tabId ? extra(tabId).next : nextSendRef)?.poke(projectId, engine),
    sides: () => branchRef?.side.working() ?? [],
    onTurnsRewound: (ids) => pages?.onTurnsRewound(ids),
    onTurnsRelabeled: (ids, conversationId) => pages?.onTurnsRelabeled(ids, conversationId),
  })
  registerReviews(app, deps.db)
  registerUndoRoutes(app, { undo, manager: deps.manager, db: deps.db })
  deps.onUndoReady?.(undo)
  const holds = (projectId: number, engine: string,tabId?:string): boolean =>
    deps.manager.isShuttingDown() || holdsForNotice(terminalState.get(projectId, engine,tabId)) || undo.holds(projectId, engine)
  // O aviso ao terminal que a cópia escondida respondeu (ask_agent ao ocupado):
  // lugar 4 do árbitro, depois do resultado de tarefa. Segura no Esc e no limite
  // como o resultado de tarefa (a marca é a do aviso dele, que nasce mais abaixo).
  const copyNotices = createCopyNotices({
    manager: deps.manager, nextSend: () => nextSendRef,
    holds: (projectId, engine) => taskWake?.decorate(projectId, engine).taskResultsHeld ?? false,
  })
  // A pergunta entregue na hora (Hermes) e a guardada (orchestrator) contam para a mesma profundidade.
  const answering = createAnswering(deps.manager)
  registerHermesRoutes(app, {
    db: deps.db, manager: deps.manager, broadcast: deps.wsHub?.broadcast, goal: (tabId) => tabId ? extra(tabId).goal : goal, answering,
    canTake: (projectId, engine, tabId?:string) => !holds(projectId, engine,tabId),
    // A lateral nasce depois (com o ramificar): a cópia é lida pela referência.
    branch: () => branchRef,
    copyNotices, copyNoticesFor: id => extra(id).copies,
    // O orchestrator também nasce depois: a pergunta a um terminal offline entra na fila dele.
    enqueue: () => orchestrator.enqueue,
  })
  const progressStore = createProgressStore({ dir: deps.config.progressDir })
  const marks = createMarksService(deps.db)
  const onTaskEnded = (taskId: number) => {
    const reopened = marks.reopenFailedDelegation(taskId)
    if (reopened) {
      const { projectId, engine } = reopened
      const tabId=isExtra(deps.db,reopened.tabId)?reopened.tabId:undefined
      deps.wsHub?.broadcast({ type: 'operator_marks', projectId, engine,...(tabId && {tabId}), marks: marks.list(projectId, engine,tabId) })
    }
    taskWake?.onTaskEnded(taskId)
  }
  registerProgressRoutes(app, { db: deps.db, store: progressStore, marks, broadcast: deps.wsHub?.broadcast })
  registerOperatorMarksRoutes(app, { db: deps.db, progress:progressStore, broadcast: deps.wsHub?.broadcast })
  let workflows:ReturnType<typeof registerWorkflows>|undefined
  const finance=registerFinance(app,deps.db,deps.usageIndexer?.lastComplete)
  const orchestrator = registerOrchestratorRoutes(app, {
    budgetBlocked:finance.blocked,
    structuredTask: id=>workflows?.structured(id)??false,
    flowLabel: id=>workflows?.label(id),
    canDelegate: (...args)=>workflows?.canDelegate(...args)??true,
    canDeliverTask: id=>workflows?.accepts(id)??true,
    db: deps.db, manager: deps.manager, broadcast: deps.wsHub?.broadcast, answering,
    canTake: (projectId, engine, tabId?:string) => !holds(projectId, engine,tabId),
    originTurn: (projectId, engine, tabId) => {
      const localId = tabId ? deps.manager.list().find(s=>s.tabId===tabId && ACTIVE.has(s.status))?.localId : liveLocalId(projectId, engine)
      return localId ? undo.tracker.openSegment(localId) : undefined
    },
    waiting: { store: progressStore, marks },
    onTaskEnded,
    onQueueChanged: (projectId) => wakeOffline?.refresh(projectId),
    hasCard: (taskId) => wakeOffline?.hasCard(taskId) ?? false,
    // O aviso nasce depois: a cadeia do terminal acordado é lida pela referência.
    wakeChainOf: (projectId, engine,tabId) => taskWake?.wakeChainOf(projectId, engine,isExtra(deps.db,tabId)?tabId:undefined),
  })
  workflows=registerWorkflows(app,deps.db,{
    budgetBlocked:finance.blocked,
    vault:cardVault.read,localVault:cardVault.local,
    authenticated:()=>!!deps.auth?.users.count(),
    sessions:()=>deps.manager.list(),secure:seguro,enqueue:orchestrator.enqueue,
    allowed:id=>isAdmin(id) && !!deps.auth?.users.access(id).allowed,
  })
  deps.onOrchestratorReady?.(orchestrator)
  // A fila do operador e o árbitro do próximo envio: depois do orchestrator (o
  // lugar 5 é ele) e antes do reinício (que cutuca o árbitro quando o aviso sai).
  const ACTIVE = new Set(['starting', 'idle', 'working', 'needs_attention'])
  const liveLocalId = (projectId: number, engine: string): string | null =>
    deps.manager.list().find((s) => s.projectId === projectId && s.engine === engine && !s.extraTab && ACTIVE.has(s.status))?.localId ?? null
  // Respostas visuais (show_page): a conversa é a da sessão viva do terminal; o turno, o trecho aberto do desfazer.
  pages = createPagesService({
    db: deps.db, dir: deps.config.pagesDir, projects: createProjectsService(deps.db),
    liveSession: (projectId, engine,tabId) => {
      const s = deps.manager.list().find((x) => x.projectId === projectId && x.engine === engine && (tabId ? x.tabId===tabId : !x.extraTab) && ACTIVE.has(x.status))
      return s ? { localId: s.localId, engineSessionId: s.engineSessionId ?? null } : undefined
    },
    openTurn: (localId) => {
      const turnId = undo.tracker.openSegment(localId)
      return turnId === undefined ? undefined : { turnId, turnKey: undo.store.turn(turnId)?.textKey ?? null }
    },
    broadcast: (m) => deps.wsHub?.broadcast(m),
  })
  // Na subida do serviço, uma vez: arquivo sem linha, temporário esquecido e linha sem arquivo.
  if (deps.sweepPages) {
    try {
      pages.sweep()
    } catch (e) {
      console.error(`[páginas] varredura da subida falhou: ${(e as Error).message}`)
    }
  }
  const pageSettings = createSettingsService(deps.db)
  registerPageRoutes(app, { pages, manager: deps.manager, settings: pageSettings, network: () => readNetwork(pageSettings), browserHost: deps.browserHost })
  const checkGuidance:import('./queue/guidance.js').CheckGuidance = link=>authorizeGuidance(link)
  const queueStore = createOperatorQueueStore(deps.db)
  const queue = createOperatorQueueService({
    checkGuidance, store: queueStore, manager: deps.manager,
    poke:(p,e)=>nextSendRef?.poke(p,e),
    broadcast: (m) => {
      deps.wsHub?.broadcast(m)
      // O cartão diz quantas mensagens do operador o terminal offline vai receber.
      wakeOffline?.refresh((m as { projectId: number }).projectId)
    },
    holds,
    acceptsMidTurn: (engine) => !!getEngine(engine).capabilities().midTurnInput,
    liveLocalId,
    resends: (localId, text) => branchRef?.resends(localId, text) ?? false,
    isShuttingDown: () => deps.manager.isShuttingDown(),
  })
  const authorizeGuidance=registerGuidance(app,deps,tab=>isExtra(deps.db,tab)?extra(tab).queue:queue)
  const nextSend = createNextSend({
    providers: [
      { name: 'operator-queue', slot: 3, offer: (ctx) => queue.offer(ctx) },
      { name: 'agent-tasks', slot: 5, offer: (ctx) => orchestrator.drain(ctx.projectId, ctx.localId) },
    ],
    holds,
    // Viva e não-working, como o hasFreeSession de sempre: a sessão revivida na
    // subida fica em `starting` até a 1ª mensagem e precisa receber o que esperou.
    // Com a auto-compactação decidida e ainda não aberta, não está livre: um
    // cutucão na mesma folga (o estado publicado no fim do turno) passaria na
    // frente dela (lugar 1).
    isFree: (localId) => {
      const s = deps.manager.get(localId)
      return !!s && deps.manager.hasFreeSession(s.projectId, { localId }) && !deps.manager.compactionPending(localId)
    },
    holdsAutomatic: id => !!deps.manager.get(id)?.codexWait,
    liveLocalId,
  })
  nextSendRef = nextSend
  registerOperatorQueueRoutes(app, { db: deps.db, queue, store: queueStore, extra })
  deps.onQueueReady?.(queue)
  deps.onNextSendReady?.(nextSend)
  registerFsRoutes(app)
  registerGroupRoutes(app, { db: deps.db })
  registerPrefsRoutes(app, { prefs: createPrefsService(deps.db) })
  registerVocabularyRoutes(app, deps.db)
  registerLocalAppRoutes(app, {
    projects: createProjectsService(deps.db), settings: createSettingsService(deps.db), ...deps.localApps,
  })
  registerIconRoutes(app, { icons: createIconService(deps.db, deps.iconify) })
  registerPhotos(app, deps.db)
  if (deps.terminalManager) {
    registerActionRoutes(app, {
      actions: createActionsStore(deps.db),
      projects: createProjectsService(deps.db),
      terminalManager: deps.terminalManager,
      broadcast: deps.wsHub?.broadcast,
    })
  }
  // O agendador nasce aqui porque precisa do manager E do broadcast, que só existem
  // montados. index.ts recebe a referência para parar o laço no shutdown.
  const schedulesStore = createSchedulesStore(deps.db, { dir: deps.config.schedulesDir })
  const scheduler = createScheduler({
    db: deps.db, store: schedulesStore, manager: deps.manager, broadcast: deps.wsHub?.broadcast,
    // Só o reinício esperando e a janela do limite fechada (o encerramento já
    // para o laço e fecha as execuções na subida). O aviso do limite que ficou
    // depois da reabertura não segura: o turno bom do agendamento o tira.
    // A escrita de um desfazer também segura (R19): pulada sem contar falha, em
    // vez de bater no `undo_writing` do rastreador e contar como erro.
    holds: (projectId, engine, tabId) => holdsForSchedule(terminalState.get(projectId, engine, tabId))
      || (undo.holds(projectId, engine) ? UNDO_HELD_TEXT : false),
  })
  registerScheduleRoutes(app, { db: deps.db, store: schedulesStore, scheduler, broadcast: deps.wsHub?.broadcast })
  deps.onSchedulerReady?.(scheduler)
  // O reinício nasce depois do orchestrator (religa as tarefas do turno
  // interrompido) e dos agendamentos (fecha as execuções que o reinício matou).
  // O broadcast do reinício (e do limite, que publica por ele) cutuca o árbitro:
  // o aviso que sai (×, Continuar, limite que reabre) libera o terminal. Na
  // microtask, e não aqui dentro: quem publica pode estar no meio do result de
  // um turno ou logo antes de mandar a retomada, e o árbitro reconfere a sessão.
  const publishTerminalState = (m: object): void => {
    deps.wsHub?.broadcast(m)
    const state = (m as { type?: string; state?: { projectId: number; engine: string } }).type === 'terminal_state'
      ? (m as { state: { projectId: number; engine: string } }).state : undefined
    if (!state) return
    // O aviso, o goal ou o resultado de tarefa que muda num terminal offline muda os motores do cartão dele.
    wakeOffline?.refresh(state.projectId)
    queueMicrotask(() => {
      // Erro aqui seria uma exceção sem dono (derruba o processo): só no log.
      try {
        const tabId = (state as {tabId?:string}).tabId
        const arbiter = tabId ? extra(tabId).next : nextSend
        arbiter.poke(state.projectId,state.engine)
      } catch (err) { console.error('[próximo envio] cutucar falhou', err) }
    })
  }
  const restart = createRestartService({
    db: deps.db, manager: deps.manager, store: terminalState,
    orchestrator: () => orchestrator,
    broadcast: publishTerminalState,
    closeInterruptedRuns: () => schedulesStore.closeInterruptedRuns(),
    onHeld: (projectId) => triageWaker.wake(projectId, 'interrupted'),
    onStarted,
    // Os resultados de tarefa pendentes e os cartões do terminal offline vão no
    // estado publicado e na lista (o goal já vem do próprio estado gravado).
    withList: (read) => wakeOffline ? wakeOffline.withCards(read) : read(),
    decorate: (projectId, engine,tabId) => ({
      ...taskWake?.decorate(projectId, engine,tabId),
      wakeRequests: wakeOffline?.cardsFor(projectId, engine,tabId) ?? [],
    }),
    decoratedTerminals: () => [...(taskWake?.terminals() ?? []), ...(wakeOffline?.terminals() ?? [])],
  })
  // O limite nasce junto do reinício: revive e publica pelo serviço dele, e
  // absorve a marca do reinício quando o limite bate.
  const limit = createUsageLimitService({
    manager: deps.manager, store: terminalState, restart,
    onLimitNotice: (projectId) => triageWaker.wake(projectId, 'usage_limit'),
  })
  // Fechar o app desliga o relógio: nenhuma retomada dispara num app fechado.
  app.addHook('onClose', async () => { limit.dispose(); restart.dispose() })
  // O goal (lugar 6) e o aviso de resultado (lugar 4): depois do reinício (que
  // revive e publica por eles). O aviso nasce AQUI, antes do startAfterListen:
  // ele tira as marcas do limite do banco na construção, e a subida do limite
  // (que limpa o adiado vencido) roda antes da dele.
  const goalService = createGoalService({
    db: deps.db, manager: deps.manager, store: terminalState, restart, nextSend: () => nextSend,
    // O goal esperando só volta sozinho sem aviso de resultado por sair (é o aviso que o acorda).
    hasPendingResults: (projectId, engine) => taskWake?.hasPending(projectId, engine) ?? false,
    // O gancho da fila roda antes do goal no fim de turno (index.ts): a marca já está posta.
    queueInterrupted: (projectId, engine) => queue.wasOwnInterrupt(projectId, engine),
  })
  const wake = createTaskWake({
    db: deps.db, manager: deps.manager, store: terminalState, restart, nextSend: id => id ? extra(id).next : nextSend, holds,
    // O goal que esperava as tarefas delegadas volta a ativo quando o aviso sai.
    onDelivered: (projectId, engine,id) => (id?extra(id).goal:goalService).onTaskResultDelivered(projectId, engine),
  })
  // Fila, pausa, objetivo e árbitro seguem a aba, inclusive depois de reabrir.
  function createExtras(tabId:string) {
    const manager = deps.manager
    const store = createOperatorQueueStore(deps.db,tabId)
    const liveLocalId = (p:number,e:string) => manager.list().find(s =>
      s.projectId===p && s.engine===e && s.tabId===tabId && ACTIVE.has(s.status))?.localId ?? null
    const holds = (p:number,e:string) => manager.isShuttingDown() ||
      holdsForNotice(terminalState.get(p,e,tabId)) || undo.holds(p,e)
    const queue:OperatorQueueService = createOperatorQueueService({store,manager,liveLocalId,holds,checkGuidance,
      poke:(p,e)=>next.poke(p,e),
      broadcast:m=>deps.wsHub?.broadcast(m), acceptsMidTurn:e=>!!getEngine(e).capabilities().midTurnInput,
      isShuttingDown:()=>manager.isShuttingDown()})
    const next = createNextSend({providers:[{name:'operator-queue',slot:3,offer:ctx=>queue.offer(ctx)}],
      holds,liveLocalId,holdsAutomatic:id=>!!manager.get(id)?.codexWait,isFree:localId=>{
        const s=manager.get(localId)
        return !!s && s.tabId===tabId && manager.hasFreeSession(s.projectId,{localId}) && !manager.compactionPending(localId)
      }})
    const goal = createGoalService({db:deps.db,manager,tabId,hasPendingResults:(p,e)=>wake.hasPending(p,e,tabId),store:createTerminalStateStore(deps.db,tabId),
      restart:{publish:(p,e)=>restart.publish(p,e,tabId)},nextSend:()=>next,
      queueInterrupted:(p,e)=>queue.wasOwnInterrupt(p,e)})
    next.register({...wake.provider,offer:ctx=>wake.provider.offer({...ctx,tabId})})
    next.register({name:'agent-tasks',slot:5,offer:ctx=>orchestrator.drain(ctx.projectId,ctx.localId)})
    next.register(goal.provider)
    const copies = createCopyNotices({
      manager: deps.manager, nextSend: () => next,
      holds: (p,e) => wake.decorate(p,e,tabId).taskResultsHeld,
    })
    next.register(copies.provider)
    return {queue,store,next,goal,copies,
      ended:(p:number,e:string)=>{wake.onSessionEnded(p,e,tabId);branchRef?.side.onSessionEnded(p,e,tabId)},
      command:goal.command, available:next.onSessionAvailable, died:queue.onSessionDied,
      operator:(p:number,e:string,queued:boolean)=>goal.onOperatorMessage(p,e,{queued}),
      result(p:number,e:string,info:import('./claude/manager.js').TurnResultInfo) {
        wake.onTurnResult(p,e,info,tabId)
        queue.onTurnResult(p,e,info)
        goal.onTurnResult(p,e,info)
      }}
  }
  deps.manager.setTabEffects?.(extra)
  goal = goalService
  taskWake = wake
  const offlineCards = createWakeOffline({
    db: deps.db, manager: deps.manager, store: terminalState, restart, nextSend: id => id ? extra(id).next : nextSend,
    onTaskEnded,
    resultsOnStart: (projectId, engine, tabId) => wake.resultsOnStart(projectId, engine, tabId),
    broadcast: (m) => deps.wsHub?.broadcast(m),
    triageWaker,
  })
  wakeOffline = offlineCards
  nextSend.register(wake.provider)
  // Mesmo lugar, registrado depois: com os dois pendentes, cada um sai numa folga.
  nextSend.register(copyNotices.provider)
  nextSend.register(goalService.provider)
  registerTerminalStateRoutes(app, { db: deps.db, restart, limit, taskWake: wake, extraGoal:id=>extra(id).goal, goal: goalService, wakeOffline: offlineCards })
  // Uma queda pode separar o tombstone da aba da notificação de suas tarefas.
  // Só revisitar pendências, depois de registrar os consumidores dos avisos.
  if (migrated(deps.db)) {
    const removed = deps.db.prepare(`SELECT DISTINCT t.to_project_id, t.requested_tab_id
      FROM tasks t JOIN terminal_tabs a ON a.tab_id=t.requested_tab_id
      WHERE t.status='queued' AND a.state='removed'`).all() as {to_project_id:number; requested_tab_id:string}[]
    for (const row of removed) orchestrator.removed?.(row.to_project_id, row.requested_tab_id)
  }
  deps.onRestartReady?.(restart)
  deps.onLimitReady?.(limit)
  deps.onTaskWakeReady?.(wake)
  deps.onWakeOfflineReady?.(offlineCards)
  deps.onGoalReady?.(goalService)
  // Ramificar a conversa: depois do goal (a troca de motor pausa o goal do destino).
  const branch = createBranchService({
    db: deps.db, manager: deps.manager, broadcast: (m) => deps.wsHub?.broadcast(m),
    store: terminalState, restart,
    side: {
      ...deps.branchTest,
      makeSession(engine, opts) {
        const factory = deps.branchTest?.makeSession
        const epoch = checkSelection(engine, opts, {installed:factory ? undefined : installedEngine})
        const session = factory ? factory(engine, opts) : getEngine(engine).createSession(opts)
        const send = session.send.bind(session)
        session.send = (text, options) => {
          checkSelection(engine, opts, { epoch })
          send(text, options)
        }
        return session
      },
    },
    // Só a volta da conversa: o desfazer que só escreve arquivos não mexe nela.
    rewinding: (projectId, engine) => undo.rewind.holds(projectId, engine),
    // A lateral escreve na pasta do terminal: respeita as travas do desfazer e
    // avisa o rastreador quando trabalha.
    holdSide: (projectId, engine) => undo.holdSide(projectId, engine),
    onSideWorking: (projectId, engine, working) => undo.onSideWorking(projectId, engine, working),
    // A ⇄ recusa o destino segurado; o pacote do /fork no Kimi e o da cópia
    // recusada esperam a soltura (o desfazer cutuca o árbitro ao soltar).
    holds: (projectId, engine) => undo.holds(projectId, engine),
    // As mensagens do operador que o ramificar não conseguiu entregar voltam à
    // fila gravada dele, pausada (ver deliver.ts).
    requeue: (projectId, engine, texts) => { queue.restore(projectId, engine, texts) },
    // No limite da espera, com a sessão livre, a entrega cutuca o árbitro (que
    // respeita os avisos e a compactação pendente) em vez de mandar direto.
    poke: (projectId, engine) => nextSend.poke(projectId, engine),
  })
  nextSend.register(branch.nextSendProvider)
  branchRef = branch
  registerBranchRoutes(app, { db: deps.db, branch })
  deps.onBranchReady?.(branch)
  registerFileRoutes(app, { manager:deps.manager, projects: createProjectsService(deps.db) })
  await registerUploadRoutes(app, { uploadsDir: deps.config.uploadsDir })
  if (deps.speech) await registerTranscribeRoutes(app, { speech: deps.speech, uploadsDir: deps.config.uploadsDir })
  if (deps.usage) await registerUsageRoutes(app, { usage: deps.usage, extraUsage: deps.extraUsage, engineUsage: deps.engineUsage })
  // Fora do `if (deps.usage)`: o relatório lê só o banco, que todo app tem.
  registerUsageReportRoutes(app, { db: deps.db, reader:finance.reader, usageIndexer: deps.usageIndexer })
  registerPluginRoutes(app, { db: deps.db, claudeBin: deps.config.claudeBin, claudeConfigDir: deps.config.claudeConfigDir })
  if (deps.terminalManager) registerTerminalRoutes(app, { db:deps.db, manager: deps.manager, terminalManager: deps.terminalManager })
  if (deps.wsHub) deps.wsHub.register(app, { extraTabs:deps.config.extraTabs,
    manager: deps.manager, db: deps.db,
    // Só o texto das pendências do agente. Nunca incluir trechos ou histórico do chat.
    decisionState(projectId, engine, tabId) {
      if (!/^[a-z0-9-]{1,32}$/.test(engine)) return
      const snapshot=progressStore.get(projectId, engine, tabId)
      const waiting = snapshot?.waiting
      if (!waiting?.length) return
      const done = marks.doneWaiting(projectId, engine, tabId).filter(text => waiting.includes(text))
      return { waiting, done, revision:snapshot?.updatedAt, itemIds:snapshot?.waitingIds }
    },
  })
  // Os servidores locais de cada terminal (16): só /proc, valem com ou sem o navegador.
  registerLocalServerRoutes(app, { db: deps.db, servicePort: deps.config.port })
  // O navegador embutido (16): rotas do hermes e do operador; o `browser_tab` passa pelo hub.
  if (deps.browserHost) {
    const browser = createBrowserFeature({ login:{local:cardVault.local,secure:seguro,isAdmin,sessions:()=>deps.manager.list()}, host: deps.browserHost, db: deps.db, uploadsDir: deps.config.uploadsDir, broadcast: (m) => deps.wsHub?.broadcast(m) })
    browser.register(app); deps.onBrowserReady?.(browser)
  }

  // Static (SPA) por ÚLTIMO: garante que as rotas /api já existem antes do
  // notFoundHandler entrar em cena (o fallback SPA usa setNotFoundHandler).
  if (deps.webDist) await registerStatic(app, deps.webDist)

  return app
}
