import type { FastifyInstance } from 'fastify'
import { registerExecutionLinks, type LinkedTask, type Executor } from './execution-links.js'
import { visibleTask, publicTask } from './execution-evidence.js'
import { migrated, isExtra } from '../tabs/store.js'
import type { Db } from '../db.js'
import type { SessionManager } from '../claude/manager.js'
import { createProjectsService, type Project } from '../projects.js'
import { createTasksService, type Task, type TaskKind } from '../tasks.js'
import { requireAdmin, canAccessProject, requireProjectAccess } from '../auth/guards.js'
import { getEngine, hasEngine } from '../engine/index.js'
import { binAvailableCached } from '../engine/available.js'
import { inTerminal } from '../delegate/offline.js'
import type { MarksService } from '../operator-marks.js'
import type { ProgressStore } from '../progress.js'
import { destination, destinationError, resolveAgentTabs } from '../delegate/destination.js'
import { RESTART_FAIL_TEXT } from '../restart/terminal-state.js'
import { ancestorWalkStart, decideDispatch, type ChainFrom } from '../delegate/chain.js'
import { offlineTaskNote, TASK_CONTRACT, wakeErrorText } from '../delegate/texts.js'
import type { Answering } from '../delegate/answering.js'

/** Desfechos lidos para o corte: folga para as falhas que não contam serem puladas. */
const RECENT_OUTCOMES = 20

/** Um pedido de um agente a outro projeto: uma tarefa, ou a pergunta que fica guardada. */
export interface AgentRequest {
  fromProjectId: number | null
  fromEngine: string | null
  target: Project
  fromTabId?:string
  requestedTabId?:string
  requestedEngine?: string
  text: string
  kind: TaskKind
  /** Nível da pergunta na cadeia de perguntas. */
  askLevel?: number
}

/** O pedido guardado, ou a recusa dos freios, em texto ao agente (e aí nada fica em `tasks`). */
export type EnqueueResult =
  | { id: number; refused?: undefined }
  | { refused: true; reason: string; message: string }

/** O que o orchestrator expõe ao resto do servidor (manager e subida). */
export interface OrchestratorHooks {
  /**
   * Entrega a próxima tarefa da fila do projeto, se ele estiver livre. Devolve
   * se entregou. `localId`: só naquela sessão (o árbitro do próximo envio
   * oferece a sessão que ficou livre, lugar 5).
   */
  drain(projectId: number, localId?: string): boolean
  removed?(projectId:number,tabId:string):void
  /**
   * Religa uma tarefa `in_progress` ao turno da sessão (reinício: o turno
   * interrompido foi retomado). Fecha como o dispatch fecharia. `false` se a
   * tarefa não está em andamento ou a sessão não está viva.
   */
  reattach(taskId: number, localId: string): boolean
  /** Fecha como falha a tarefa cujo turno o reinício matou e não vai ser retomado. */
  failInterrupted(taskId: number): void
  /**
   * Passa o pedido pelos freios, guarda-o na fila do alvo e o entrega na hora se
   * o alvo já estiver livre. O acesso aos dois projetos é de quem chama.
   */
  enqueue(req: AgentRequest, link?: (id:number)=>void): EnqueueResult
}

export function registerOrchestratorRoutes(
  app: FastifyInstance,
  deps: {
    db: Db; manager: SessionManager; broadcast?: (msg: object) => void
    waiting?: { store: ProgressStore; marks: MarksService }
    /**
     * O terminal (projeto + motor) pode receber uma tarefa agora? Falso com
     * aviso aberto esperando o operador: a tarefa espera, como a fila do
     * operador. Ausente = todos podem.
     */
    originTurn?: (projectId: number, engine: string,tabId?:string) => number | undefined
    structuredTask?:(task:number)=>boolean
    budgetBlocked?:(project:number,engine?:string)=>boolean
    flowLabel?:(task:number)=>string|undefined
    canDelegate?: (root:number,project:number,tab?:string,from?:number)=>boolean
    canDeliverTask?: (taskId:number)=>boolean
    canTake?: (projectId: number, engine: string, tabId?:string) => boolean
    /**
     * A tarefa terminou (concluída ou falha) e o resultado já está gravado: o
     * aviso ao terminal que a encaminhou. Uma falha dele não pode desfazer o fim.
     */
    onTaskEnded?: (taskId: number) => void
    /**
     * A tarefa do aviso de resultado que acordou o terminal (a mais antiga do
     * aviso), enquanto o turno dele não termina. Quem delega nesse turno cria uma
     * irmã dela. Ausente = nenhum terminal conta como acordado.
     */
    wakeChainOf?: (projectId: number, engine: string,tabId?:string) => { taskId: number } | undefined
    /** Quem está respondendo a uma pergunta agora, dividido com a rota do Hermes: a pergunta guardada conta para a profundidade. */
    answering?: Answering
    /** A fila do projeto alvo mudou: um pedido entrou, foi entregue ou voltou. Uma falha dele não desfaz a mudança. */
    onQueueChanged?: (toProjectId: number) => void
    /** O operador está vendo o cartão que pede para acordar o destino deste pedido? Ausente = nenhum tem cartão. */
    hasCard?: (taskId: number) => boolean
  },
): OrchestratorHooks {
  const projects = createProjectsService(deps.db)
  const tasks = createTasksService(deps.db)
  const links=registerExecutionLinks(app,deps.db,deps.manager)
  const budget = Number(process.env.CLAUDINEI_CHAIN_TOKEN_BUDGET ?? 0)
  if (!Number.isSafeInteger(budget) || budget < 0) throw new Error('CLAUDINEI_CHAIN_TOKEN_BUDGET inválido')

  const chainLimit = (id: number) => {
    const value = (deps.db.prepare('SELECT budget FROM tasks WHERE id=?').get(id) as {budget?:number} | undefined)?.budget
    return { ceiling: budget, limit: value && value > 0 ? (budget ? Math.min(budget, value) : value) : budget }
  }
  app.get('/api/task-cost/:root', async (req, reply) => {
    const id = Number((req.params as {root:string}).root)
    if (!Number.isSafeInteger(id) || id <= 0) return reply.code(400).send({ error: 'invalid_root' })
    const chain = deps.db.prepare(`SELECT id, from_project_id AS source, to_project_id AS project, to_engine AS engine, status, spent_tokens AS tokens,
      usage_json AS usage, started_at AS started, updated_at AS ended FROM tasks WHERE root_task_id=? OR id=? ORDER BY id`)
      .all(id,id) as Array<{id:number;source:number|null;project:number;usage:string|null}>
    const allowed = (r:typeof chain[number]) => visibleTask(req.authUser,{fromProjectId:r.source,toProjectId:r.project})
    if (!chain.some(r => r.id === id && allowed(r))) return reply.code(404).send({ error: 'not_found' })
    const rows = chain.filter(r => allowed(r)).map(({source, ...r}) => ({ ...r, usage: r.usage ? JSON.parse(r.usage) : null }))
    const parent = deps.db.prepare(`SELECT u.id, u.project_id AS project, u.usage_json AS usage
      FROM tasks t JOIN undo_turns u ON u.id=t.origin_turn AND u.project_id=t.from_project_id AND u.engine=t.from_engine
      WHERE t.id=?`).get(id) as { id:number; project:number; usage:string|null } | undefined
    const origin = parent && canAccessProject(req.authUser, parent.project)
      ? { id:parent.id, usage:parent.usage ? JSON.parse(parent.usage) : null } : undefined
    return { rows, origin, ...chainLimit(id) }
  })
  app.put('/api/task-cost/:root', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    const id = Number((req.params as {root:string}).root)
    const n = (req.body as {limit?:number})?.limit
    if (!Number.isSafeInteger(id) || typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0 || (budget && n > budget))
      return reply.code(400).send({ error: 'invalid_budget' })
    const result = deps.db.prepare('UPDATE tasks SET budget=? WHERE id=? AND root_task_id=id').run(n || null, id)
    if (!result.changes) return reply.code(404).send({ error: 'not_found' })
    return chainLimit(id)
  })

  function origin(t:LinkedTask){
    const label=t.fromProjectId==null && deps.flowLabel?.(t.id)
    return label?{...t,fromProjectName:label}:t
  }
  const broadcastTask = (id: number): void => {
    const task = tasks.get(id)
    // Uma falha da tela não desfaz o que já foi gravado, nem vira erro a quem pediu.
    try { if (task) deps.broadcast?.({ type: 'task_update', task:origin(links.attach([task])[0]) }) } catch (err) { console.error('[orchestrator] publicar a tarefa falhou', err) }
  }

  const taskEnded = (id: number): void => {
    try { deps.onTaskEnded?.(id) } catch (err) { console.error('[orchestrator] aviso de fim de tarefa falhou', err) }
  }

  const queueChanged = (toProjectId: number): void => {
    try { deps.onQueueChanged?.(toProjectId) } catch (err) { console.error('[orchestrator] aviso de mudança na fila falhou', err) }
  }

  /** Marca o nível da pergunta guardada na sessão que a recebe; devolve quem solta. Tarefa não marca nada. */
  const markAnswering = (task: Task, localId: string | undefined): (() => void) | undefined =>
    task.kind === 'question' && localId ? deps.answering?.mark(localId, task.askLevel ?? 1) : undefined

  // Fim do turno que executa a tarefa: grava o resultado e avisa. Mesmo fecho
  // para a entrega (drain) e para a tarefa religada depois de um reinício.
  const onTaskEnd = (task: Task, release?: () => void, attempt?:Executor) => (status: 'completed' | 'failed', result: string, spent?: number): void => {
    release?.()
    if (tasks.get(task.id)?.status!=='in_progress') return
    if (attempt) {
      const link=links.get(task.id)
      if (link?.attempt!==attempt.attempt) return
      links.remember(link,deps.manager.get(attempt.localId))
    }
    tasks.setResult(task.id, status, result, spent)
    broadcastTask(task.id)
    taskEnded(task.id)
    // Falha (timeout/dead/stopped/busy) não passa por onSessionAvailable —
    // sem este drain a próxima queued do projeto ficaria parada até o
    // próximo POST /dispatch. setImmediate quebra a reentrância do caminho
    // em que o onComplete é chamado sincronamente pelo dispatchTask.
    if (status === 'failed') setImmediate(() => drain(task.toProjectId))
  }

  // O destino morreu antes de responder: o pedido volta à fila com o motivo. Não
  // é um fim: quem pediu não é avisado e não conta como falha. Nada é reenviado
  // sozinho a um destino offline (só o clique do operador); com outra sessão
  // viva (outro motor), porém, não há cartão, e sem este drain o pedido ficaria
  // parado em silêncio.
  const onStillborn = (task: Task, release?: () => void, attempt?:Executor) => (reason: string): void => {
    release?.()
    if (attempt && links.get(task.id)?.attempt!==attempt.attempt) return
    if (!tasks.requeue(task.id, wakeErrorText(reason))) return
    // Quem perguntou foi excluído nesse meio tempo: a resposta não teria a quem chegar.
    if (task.kind === 'question' && tasks.get(task.id)?.fromProjectId == null) {
      tasks.cancelQueued(task.id)
      taskEnded(task.id)
    }
    broadcastTask(task.id)
    queueChanged(task.toProjectId)
    if (deps.manager.hasActiveSession(task.toProjectId)) setImmediate(() => drain(task.toProjectId))
  }

  // Entrega a queued mais antiga do projeto alvo, se ele estiver livre agora.
  // Único caminho de entrega: o dispatch HTTP sempre cria a tarefa como
  // 'queued' e chama drain em seguida — a "entrega imediata" é só o caso em
  // que o alvo já está livre nesse instante. O encadeamento da fila (tarefa
  // termina → próxima é entregue) vem do hook onSessionAvailable do manager
  // chamando drain de novo quando o alvo volta a ficar livre.
  //
  // Terminal com aviso aberto (`canTake` falso) não recebe: a tarefa espera o
  // aviso sair, e o árbitro cutuca quando ele sai. A escolha vai inteira ao
  // manager, antes de marcar a tarefa: sem sessão que sirva, ela segue queued.
  const drain = (projectId: number, localId?: string): boolean => {
    const available = deps.manager.freeTaskTargets(projectId,{localId}).filter(s =>
      (s.engine !== 'codex' || !deps.manager.get(s.localId)?.codexWait) &&
      (!deps.canTake || deps.canTake(projectId,s.engine,s.extra ? s.tabId : undefined)))
    let next = tasks.nextForTabs(projectId,available)
    // Uma autorização vencida cancela só a etapa vinculada. Não bloqueia a próxima.
    while(next && deps.canDeliverTask && !deps.canDeliverTask(next.id)){
      broadcastTask(next.id)
      next = tasks.nextForTabs(projectId,available)
    }
    if (!next) return false
    const chosen = available.find(s=>next.requestedTabId ? s.tabId===next.requestedTabId :
      !s.extra && (!next.requestedEngine || next.requestedEngine===s.engine))
    if (!chosen || !tasks.markInProgress(next.id,chosen.engine,chosen.tabId)) return false
    const attempt=links.start(tasks.get(next.id)!,deps.manager.get(chosen.localId))
    const target = { localId:chosen.localId, tabId:chosen.tabId }
    const release = markAnswering(next,chosen.localId)
    // O contrato vai só na mensagem entregue, e só na tarefa; o banco guarda a descrição como veio.
    const text = next.kind === 'question' || deps.structuredTask?.(next.id) ? next.description : next.description + TASK_CONTRACT
    const delivered = deps.manager.dispatchTask(next.toProjectId, next.fromProjectName ?? 'unknown', text, onTaskEnd(next, release, attempt), undefined,
      { ...target, flowLabel:deps.flowLabel?.(next.id), kind: next.kind, onStillborn: onStillborn(next, release, attempt),
        onDeferred: reason => {
          if (attempt && links.get(next.id)?.attempt!==attempt.attempt) return
          release?.()
          tasks.requeue(next.id, reason==='codex_login' ? null : wakeErrorText(reason))
          broadcastTask(next.id)
          queueChanged(next.toProjectId)
        } })
    broadcastTask(next.id)
    queueChanged(next.toProjectId)
    return !!delivered
  }

  /**
   * De onde nasce a tarefa que o terminal (projeto + motor) delega agora:
   * acordado por um resultado → irmã da tarefa do aviso; executando uma tarefa
   * recebida → filha dela; senão (operador, agenda, `/goal`) → cadeia nova. Sem
   * projeto ou motor de origem não há terminal a consultar: os freios da cadeia
   * (ancestral, profundidade, teto) dependem do `fromEngine` que o hermes manda, e
   * sem ele a tarefa abre uma cadeia nova (só o corte ainda vale). Tarefa sem cadeia
   * gravada (de antes dos freios) vale como raiz dela mesma, no nível 0.
   */
  const chainFrom = (fromProjectId: number | null, fromEngine: string | null,fromTabId?:string): ChainFrom => {
    if (fromProjectId == null || fromEngine == null) return { kind: 'root' }
    const wokenId = deps.wakeChainOf?.(fromProjectId, fromEngine,fromTabId)?.taskId
    const woken = wokenId != null ? tasks.get(wokenId) : undefined
    if (woken) {
      return { kind: 'sibling', woken: { id: woken.id, parentTaskId: woken.parentTaskId, rootTaskId: woken.rootTaskId ?? woken.id, depth: woken.depth ?? 0 } }
    }
    // A mais recente: o turno em andamento é o da última tarefa entregue.
    const mother = tasks.inProgressFor(fromProjectId, fromEngine,fromTabId).at(-1)
    if (mother) {
      return { kind: 'child', mother: { id: mother.id, rootTaskId: mother.rootTaskId ?? mother.id, depth: mother.depth ?? 0 } }
    }
    return { kind: 'root' }
  }

  const enqueue = ({ fromProjectId, fromEngine, target, requestedEngine, text, kind, askLevel, fromTabId,requestedTabId }: AgentRequest,
    link?: (id: number) => void): EnqueueResult => {
    // A etapa de um fluxo já admitido usa link e origem nula. Um bloqueio novo
    // só vale na entrada de outra delegação, nunca na retirada da fila.
    if(kind==='task'&&!(fromProjectId===null&&link)&&
      (deps.budgetBlocked?.(target.id,requestedEngine??target.engines[0])||
       fromProjectId!=null&&deps.budgetBlocked?.(fromProjectId)))
      return {refused:true,reason:'financeLimit',message:'Budget limit reached. Review the budget in Usage.'}
    // Os freios, antes de criar o pedido.
    const from = chainFrom(fromProjectId, fromEngine,fromTabId)
    const walkStart = ancestorWalkStart(from)
    const root = from.kind === 'child' ? from.mother.rootTaskId : from.kind === 'sibling' ? from.woken.rootTaskId : null
    if(root!=null && deps.canDelegate && !deps.canDelegate(root,target.id,requestedTabId,from.kind==='child'?from.mother.id:from.kind==='sibling'?from.woken.id:root))
      return {refused:true,reason:'workflow',message:'Workflow origin or destination is not available for delegation.'}
    const decision = decideDispatch({
      from,
      targetProjectId: target.id,
      targetName: target.name,
      openAncestorOrigins: kind === 'task' && walkStart != null ? tasks.openAncestorOrigins(walkStart,requestedTabId) : [],
      tasksInRoot: root != null ? tasks.countInRoot(root) : 0,
      recent: fromProjectId != null ? tasks.recentOutcomes(fromProjectId, fromEngine, target.id, RECENT_OUTCOMES) : [],
      now: Date.now(),
    })
    if (!decision.ok) return { refused: true, reason: decision.reason, message: decision.message }
    if (fromProjectId && fromEngine) {
      const active = deps.db.prepare(`SELECT id FROM tasks WHERE from_project_id=? AND from_engine=? AND to_project_id=?
        AND requested_engine IS ? ${migrated(deps.db)?'AND from_tab_id IS ? AND requested_tab_id IS ?':''} AND status IN ('queued','in_progress') AND kind=? AND description=? AND (? IS NULL OR root_task_id=?) LIMIT 1`)
        .get(fromProjectId, fromEngine, target.id, requestedEngine ?? null,...(migrated(deps.db)?[fromTabId??null,requestedTabId??null]:[]), kind, text, root, root) as { id: number } | undefined
      if (active) {
        return {
          refused: true, reason: 'duplicate',
          message: kind === 'question'
            ? `Identical question #${active.id} is already pending. Do not ask it again.`
            : `Identical task #${active.id} is already pending. Do not dispatch it again.`,
        }
      }
    }
    const limit = root == null ? 0 : chainLimit(root).limit
    if (limit && root != null && tasks.spentInRoot(root) >= limit) {
      return { refused: true, reason: 'budget', message: 'Chain token budget reached. Report the work completed so far.' }
    }

    // Lido antes de criar: depois que o pedido existe, nada mais pode recusá-lo.
    const origin = from.kind === 'root' && fromProjectId && fromEngine ? deps.originTurn?.(fromProjectId, fromEngine,fromTabId) : undefined
    // Sempre nasce queued; drain entrega na hora se o alvo já estiver livre
    // (cobrindo também a janela entre o check de disponibilidade e o insert).
    // A tarefa e o vínculo com a pendência precisam existir antes da entrega,
    // inclusive quando o destino termina o turno de forma síncrona.
    const id = deps.db.transaction(() => {
      const task = tasks.create(fromProjectId, target.id, text, 'queued', fromEngine, decision.chain, { kind, askLevel, requestedEngine,fromTabId,requestedTabId })
      if (origin) deps.db.prepare('UPDATE tasks SET origin_turn=? WHERE id=?').run(origin, task.id)
      link?.(task.id)
      return task.id
    })()
    broadcastTask(id)
    queueChanged(target.id)
    drain(target.id)
    return { id }
  }

  app.get('/api/orchestrator/tasks', async (req) => {
    const { limit, id, view } = req.query as { limit?: string; id?: string; view?:string }
    const project = (t:LinkedTask) => view==='evidence' || req.authUser?.kind==='user' ? publicTask(req.authUser,origin(t),view==='evidence') : origin(t)
    if (id !== undefined) {
      const task = Number.isSafeInteger(Number(id)) ? tasks.get(Number(id)) : undefined
      return task && visibleTask(req.authUser,task) ? links.attach([task]).map(project) : []
    }
    const parsed = limit ? Number(limit) : undefined
    return links.attach(tasks.list(parsed && parsed > 0 ? parsed : undefined)
      .filter(t=>visibleTask(req.authUser,t))).map(project)
  })

  // Consulta explícita: não insere resultados antigos no prompt de toda sessão.
  app.get('/api/orchestrator/memory', async (req, reply) => {
    const { projectId, query } = req.query as { projectId?: string; query?: string }
    const project = Number(projectId)
    if (!Number.isSafeInteger(project) || project < 1 || typeof query !== 'string' || !query.trim() || query.length > 160) {
      return reply.code(400).send({ error: 'invalid_query' })
    }
    if (!requireProjectAccess(req, reply, project)) return
    return deps.db.prepare(`SELECT id, updated_at AS at, substr(description,1,180) AS task, substr(result,1,500) AS summary
      FROM (SELECT * FROM tasks WHERE to_project_id=? AND status='completed' AND result IS NOT NULL ORDER BY id DESC LIMIT 200)
      WHERE instr(lower(description),lower(?)) OR instr(lower(result),lower(?))
      ORDER BY id DESC LIMIT 5`).all(project, query.trim(), query.trim())
  })

  app.post('/api/orchestrator/dispatch', async (req, reply) => {
    const body = req.body as { fromProjectId?: number; toProjectName?: string;fromTabId?:string;toTabId?:string; description?: string; fromEngine?: string; toEngine?: unknown; waitingItem?: unknown; waitingRevision?:string }
    if (typeof body?.toProjectName !== 'string' || !body.toProjectName.trim() || typeof body.description !== 'string' || !body.description.trim()) {
      return reply.code(400).send({ error: 'toProjectName and description are required' })
    }
    // Mesmo teto do mural/ask: a descrição vai ao SQLite e ao broadcast WS.
    if (body.description.length > 50_000) {
      return reply.code(400).send({ error: 'description must be at most 50000 chars' })
    }
    const dest = destination(projects.list().filter(p=>canAccessProject(req.authUser,p.id)), body.toProjectName, body.toEngine)
    if (!dest.target) {
      // Para um usuário restrito, projeto inexistente e inacessível são indistinguíveis.
      if (dest.status === 404 && req.authUser?.kind === 'user' && !req.authUser.isAdmin)
        return reply.code(403).send({ error: 'forbidden_project' })
      return reply.code(dest.status).send({ error: dest.error })
    }
    const { target } = dest
    if (!requireProjectAccess(req, reply, target.id)) return

    const fromProject = body.fromProjectId ? projects.get(Number(body.fromProjectId)) : undefined

    // fromEngine é auto-declarado pelo MCP (env da sessão); valida contra o registry.
    const fromEngine = typeof body.fromEngine === 'string' && hasEngine(body.fromEngine) ? body.fromEngine : null
    const fromProjectId = fromProject?.id ?? null
    if (fromProjectId != null && !requireProjectAccess(req, reply, fromProjectId)) return

    const address=resolveAgentTabs(deps.db,dest,body,fromProject,fromEngine,deps)
    if (address.status !== undefined) return reply.code(address.status).send({error:address.error})
    const {fromTabId,requestedTabId,differentTab,requested}=address
    const error = destinationError(deps.manager, target, requested, fromProject?.id, fromEngine,differentTab)
    if (error) return reply.code(400).send({ error })
    let link: ((id: number) => void) | undefined
    const { waiting } = deps
    const sourceExtra=isExtra(deps.db,fromTabId)?fromTabId:undefined
    const quote = body.waitingItem
    if (quote !== undefined) {
      if (!waiting || !fromProjectId || !fromEngine || !requested || typeof quote !== 'string' || !quote.trim()) {
        return reply.code(400).send({ error: 'invalid waiting item or missing source or target engine' })
      }
      const list=waiting.store.get(fromProjectId, fromEngine,sourceExtra)
      if (!list?.waiting.includes(quote) || (body.waitingRevision!==undefined && list.waitingIds[list.waiting.indexOf(quote)]!==body.waitingRevision)
          || waiting.marks.doneWaiting(fromProjectId, fromEngine,sourceExtra).includes(quote)) {
        return reply.code(409).send({ code: 'waiting_resolved', error: 'Esta pendência já foi resolvida.' })
      }
      if (inTerminal(deps.db, target.id, requested,requestedTabId)
          || (!deps.manager.hasActiveSession(target.id, requested,requestedTabId) && !binAvailableCached(getEngine(requested).bin()))) {
        return reply.code(409).send({ code: 'handoff_engine_unavailable', error: 'Engine indisponível neste terminal.' })
      }
      link = id => {
        waiting.marks.create({ projectId: fromProjectId, engine: fromEngine, engineSessionId: null, pos: null,
          origin: 'agent_waiting', state: 'done', quote, prefix: '', suffix: '', delegatedTaskId: id },sourceExtra)
      }
    }
    const r = enqueue({ fromProjectId, fromEngine, target, fromTabId, requestedTabId, requestedEngine: requested, text: body.description, kind: 'task' }, link)
    // A recusa volta como resposta normal (200), para o hermes entregá-la ao agente
    // como texto, sem quebrar o turno.
    if (r.refused) return r
    if (link && waiting && fromProjectId && fromEngine) {
      deps.broadcast?.({ type: 'operator_marks', projectId: fromProjectId, engine: fromEngine, ...(sourceExtra && {tabId:sourceExtra}),marks: waiting.marks.list(fromProjectId, fromEngine,sourceExtra) })
    }
    return deps.hasCard?.(r.id) ? { id: r.id, note: offlineTaskNote(requested ? `${target.name} (${requested})` : target.name) } : { id: r.id }
  })

  const reattach = (taskId: number, localId: string): boolean => {
    const task = tasks.get(taskId)
    if (task?.status !== 'in_progress' || (task.toTabId && deps.manager.get(localId)?.tabId!==task.toTabId)) return false
    const release = markAnswering(task, localId)
    const attempt=links.get(task.id)
    if (deps.manager.watchTurn(localId, onTaskEnd(task, release, attempt))) {
      links.reattach(task,deps.manager.get(localId))
      broadcastTask(taskId)
      return true
    }
    release?.()
    return false
  }

  const failInterrupted = (taskId: number): void => {
    // Só a que segue em andamento: uma que já fechou guarda o próprio resultado.
    if (tasks.get(taskId)?.status !== 'in_progress') return
    tasks.setResult(taskId, 'failed', RESTART_FAIL_TEXT)
    broadcastTask(taskId)
    taskEnded(taskId)
  }

  function removed(projectId:number,tabId:string) {
    for (const task of tasks.queuedTo(projectId)) {
      if (task.requestedTabId!==tabId) continue
      tasks.setResult(task.id,'failed','Destination tab was removed.')
      broadcastTask(task.id)
      taskEnded(task.id)
    }
    queueChanged(projectId)
  }
  return { drain, reattach, failInterrupted, enqueue, removed }
}
