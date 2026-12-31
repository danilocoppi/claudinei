import type { FastifyInstance } from 'fastify'
import { isExtra, resolveStored, tabsFor } from '../tabs/store.js'
import type { Db } from '../db.js'
import type { SessionManager } from '../claude/manager.js'
import { createProjectsService } from '../projects.js'
import { createMuralService } from '../mural.js'
import { createGroupsService } from '../groups.js'
import { canAccessProject, requireProjectAccess } from '../auth/guards.js'
import type { GoalService } from '../goal/goal.js'
import { GOAL_EVIDENCE_MAX } from '../goal/texts.js'
import { fail, UserError } from '../user-error.js'
import { ASK_TIMEOUT_TEXT } from '../claude/manager.js'
import type { BranchService } from '../branch/service.js'
import { COPY_CLOSED_MESSAGE, COPY_EMPTY_MESSAGE, COPY_TIMEOUT_MESSAGE, copySupported } from '../branch/side.js'
import type { CopyNotices } from '../delegate/copy-notice.js'
import { createAnswering, type Answering } from '../delegate/answering.js'
import { decideAsk } from '../delegate/chain.js'
import { engineUses, inTerminal, isOffline } from '../delegate/offline.js'
import { destination, destinationError, resolveAgentTabs } from '../delegate/destination.js'
import { createOrigins } from '../delegate/origin.js'
import { copyAnswerText, offlineQuestionText } from '../delegate/texts.js'
import { readTurnPacket } from '../delegate/turn-packet.js'
import { getEngine, hasEngine } from '../engine/index.js'
import type { OrchestratorHooks } from './orchestrator.js'

// Teto de tamanho: título/conteúdo/pergunta vão direto ao SQLite e ao
// broadcast WS — sem limite, um agente em loop incha o banco de todos.
const MAX_TITLE_CHARS = 500
const MAX_TEXT_CHARS = 50_000

export function registerHermesRoutes(
  app: FastifyInstance,
  deps: {
    db: Db; manager: SessionManager; broadcast?: (msg: object) => void
    /**
     * O terminal (projeto + motor) pode receber uma pergunta agora? Falso com
     * aviso aberto esperando o operador: o ask_agent falha na hora, sem injetar.
     * Ausente = todos podem.
     */
    canTake?: (projectId: number, engine: string,tabId?:string) => boolean
    /** Quem está respondendo a uma pergunta agora, dividido com o orchestrator (as guardadas). Ausente = só as desta rota. */
    answering?: Answering
    /** O serviço do goal (nasce depois destas rotas, por isso a referência tardia). Ausente = nenhum goal ativo. */
    goal?: (tabId?:string) => Pick<GoalService, 'done'> | undefined
    /**
     * O serviço de ramificar a conversa (nasce depois destas rotas, como o
     * goal): a cópia escondida responde ao alvo ocupado. Ausente = o ocupado
     * falha como antes.
     */
    branch?: () => Pick<BranchService, 'answerAsCopy'> | undefined
    /**
     * Guarda a pergunta a um terminal offline na fila dos pedidos (o
     * orchestrator nasce depois destas rotas). Ausente = o offline falha como antes.
     */
    enqueue?: () => OrchestratorHooks['enqueue'] | undefined
    /** O aviso ao terminal copiado, no fim do turno dele. */
    copyNotices?: Pick<CopyNotices, 'add'>
    copyNoticesFor?: (id:string)=>Pick<CopyNotices,'add'>
    /** Só os testes: o prazo inteiro da cópia (padrão 120 s) e a leitura do pacote do turno. */
    copyTimeoutMs?: number
    readPacket?: typeof readTurnPacket
  },
) {
  const projects = createProjectsService(deps.db)
  const board = createMuralService(deps.db)
  const groups = createGroupsService(deps.db)
  const { originOf } = createOrigins(deps.db, deps.manager)

  /** O rótulo do último motor de um terminal offline; ausente se ele está aberto ou nunca foi usado. */
  const lastEngineOf = (projectId: number): string | undefined => {
    if (inTerminal(deps.db, projectId)) return undefined
    const { suggested, used } = engineUses(deps.db, projectId)
    return used && suggested ? getEngine(suggested).capabilities().label : undefined
  }

  // Grupo e setor vão junto: o Hermes os põe nas instructions, para o agente
  // saber a que projeto (e a que área) o terminal pertence. O setor de um
  // projeto dentro de grupo é o do grupo.
  app.get('/api/hermes/projects', async (req) => {
    const live = deps.manager.activeEnginesByProject()
    const groupList = groups.list()
    const groupById = new Map(groupList.map((g) => [g.id, g]))
    const sectorName = new Map(groups.listSectors().map((s) => [s.id, s.name]))
    return projects.list()
      .filter((p) => canAccessProject(req.authUser, p.id))
      .map((p) => {
        const group = p.groupId != null ? groupById.get(p.groupId) : undefined
        const sectorId = p.sectorId ?? group?.sectorId ?? null
        const sector = sectorId != null ? sectorName.get(sectorId) : undefined
        const activeEngines = [...(live.get(p.id) ?? [])]
        const tabs=tabsFor(deps.db,p.id).filter(t=>t.state!=='removed')
        const options=tabs.filter(t=>tabs.some(o=>o.engine===t.engine && o.tabId!==t.tabId))
        const lastEngine = activeEngines.length ? undefined : lastEngineOf(p.id)
        return {
          id: p.id,
          name: p.name,
          ...(options.length && {tabs:options.map(({name,engine,tabId})=>({name,engine,tabId}))}),
          hasActiveSession: activeEngines.length > 0,
          ...(activeEngines.length ? { activeEngines } : {}),
          ...(group ? { group: group.name } : {}),
          ...(sector ? { sector } : {}),
          ...(lastEngine ? { lastEngine } : {}),
        }
      })
  })

  app.get('/api/hermes/board', async (req) => {
    const { limit } = req.query as { limit?: string }
    const parsed = limit ? Number(limit) : undefined
    return board.list(parsed && parsed > 0 ? parsed : undefined)
      .filter((post) => canAccessProject(req.authUser, post.projectId))
  })

  app.post('/api/hermes/board', async (req, reply) => {
    const body = req.body as { projectId?: number; title?: string; content?: string; tabId?:string; engine?:string }
    if (!body?.projectId || !body?.title || !body?.content) {
      return reply.code(400).send({ error: 'projectId, title and content are required' })
    }
    if (body.title.length > MAX_TITLE_CHARS || body.content.length > MAX_TEXT_CHARS) {
      return reply.code(400).send({ error: `title must be at most ${MAX_TITLE_CHARS} chars and content at most ${MAX_TEXT_CHARS} chars` })
    }
    const project = projects.get(Number(body.projectId))
    if (!project) return reply.code(400).send({ error: 'project does not exist' })
    if (!requireProjectAccess(req, reply, project.id)) return
    const tabId=tabsFor(deps.db,project.id).find(t=>t.state!=='removed' &&
      (body.tabId?t.tabId===body.tabId:t.engine===body.engine&&!isExtra(deps.db,t.tabId)))?.tabId
    const result = board.publish(project.id, body.title, body.content,tabId)
    deps.broadcast?.({
      type: 'board_post', ...(tabId&&{tabId}),
      id: result.id,
      projectId: project.id,
      projectName: project.name,
      title: body.title,
      content: body.content,
    })
    return reply.code(201).send(result)
  })

  // O goal_done do agente: o goal do terminal (projeto + motor) está cumprido.
  app.post('/api/hermes/goal-done', async (req, reply) => {
    const body = (req.body ?? {}) as { projectId?: unknown; engine?: unknown; evidence?: unknown }
    const project = projects.get(Number(body.projectId))
    if (!project) return reply.code(404).send({ error: 'project does not exist' })
    if (!requireProjectAccess(req, reply, project.id)) return
    const engine = typeof body.engine === 'string' ? body.engine : ''
    if (!engine) return reply.code(400).send({ error: 'engine is required' })
    const evidence = typeof body.evidence === 'string' ? body.evidence : ''
    if (evidence.trim().length === 0 || evidence.length > GOAL_EVIDENCE_MAX) {
      return reply.code(400).send({ error: `evidence is required, at most ${GOAL_EVIDENCE_MAX} characters` })
    }
    let tabId: string | undefined
    try { tabId = resolveStored(deps.db,project.id,engine,(req.body as {tabId?:string}).tabId)?.tabId }
    catch { return reply.code(409).send(fail('tab_unavailable','choose an active tab')) }
    const r = deps.goal?.(isExtra(deps.db,tabId) ? tabId : undefined)?.done(project.id, engine, evidence) ?? { ok: false as const, error: 'no_active_goal' }
    if (!r.ok) return reply.code(409).send(fail('no_active_goal', 'no active goal in this terminal'))
    return { ok: true }
  })

  const answering = deps.answering ?? createAnswering(deps.manager)

  /** Solta a marca da sessão no fim do turno da pergunta. */
  const release = (localId: string, drop: () => void, err: unknown): void => {
    // Prazo vencido: o turno ainda está aberto, e a marca vale até ele acabar.
    if ((err as Error | undefined)?.message === ASK_TIMEOUT_TEXT && deps.manager.watchTurn(localId, drop)) return
    drop()
  }

  app.post('/api/hermes/ask', async (req, reply) => {
    const body = req.body as { fromProjectId?: number; toProjectName?: string;fromTabId?:string;toTabId?:string; question?: string; fromEngine?: unknown; toEngine?: unknown }
    if (typeof body?.toProjectName !== 'string' || !body.toProjectName.trim() || typeof body.question !== 'string' || !body.question.trim()) {
      return reply.code(400).send({ error: 'toProjectName and question are required' })
    }
    if (body.question.length > MAX_TEXT_CHARS) {
      return reply.code(400).send({ error: `question must be at most ${MAX_TEXT_CHARS} chars` })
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
    if (fromProject && !requireProjectAccess(req, reply, fromProject.id)) return
    const fromLabel = fromProject?.name ?? 'unknown'

    // Encerrando (reinício do serviço): o motivo é este, e não o aviso do terminal.
    if (deps.manager.isShuttingDown()) {
      return reply.code(400).send({
        error: 'Claudinei is shutting down (service restart in progress); try again in a minute, '
          + 'or use dispatch_task instead (the task waits for the restart)',
      })
    }
    // Motor desconhecido vale como ausente: a profundidade usa o maior nível do projeto.
    const fromEngine = typeof body.fromEngine === 'string' && hasEngine(body.fromEngine) ? body.fromEngine : undefined
    const address=resolveAgentTabs(deps.db,dest,body,fromProject,fromEngine,deps)
    if (address.status !== undefined) return reply.code(address.status).send({error:address.error})
    const {fromTabId,requestedTabId,differentTab,requested}=address
    const error = destinationError(deps.manager, target, requested, fromProject?.id, fromEngine,differentTab)
    if (error) return reply.code(400).send({ error })
    const decision = decideAsk(answering.levelOf(fromProject?.id, fromEngine,fromTabId))
    // Recusa em texto, nunca como erro: o turno de quem pergunta segue.
    if (!decision.ok) return { refused: true, reason: decision.reason, message: decision.message }

    const question = body.question
    const extra=isExtra(deps.db,requestedTabId)?requestedTabId:undefined
    const accept = (engine: string) => (!requested || engine === requested) && (deps.canTake?.(target.id, engine,extra) ?? true)
    // Sem await entre a escolha e o askAgent: a sessão livre escolhida aqui é a que recebe a pergunta.
    const pick = deps.manager.askTarget(target.id, { accept,tabId:requestedTabId })
    const branch = deps.branch?.()

    // Sem destino explícito no próprio projeto, aguardar o outro motor
    // em vez de abrir uma cópia ou cair de volta na sessão de origem.
    const waitForPeer = address.implicitSelf && (!pick || pick.busy)
    const waitForLogin = pick?.engine === 'codex' && !!deps.manager.get(pick.localId)?.codexWait
    if (pick?.busy && branch && !waitForPeer && !waitForLogin) {
      // O motor sem cópia (o Kimi) falha como antes, sem ler o pacote do turno.
      // O Codex sem turno fechado só o corte revela: a recusa vem da cópia.
      if (!copySupported(pick.engine)) return reply.code(400).send({ error: BUSY_TEXT })
      // Ocupado: a cópia escondida da conversa responde, com o pacote do turno em
      // andamento. Os 120 s valem para tudo: a leitura do pacote gasta deles.
      const budget = deps.copyTimeoutMs ?? COPY_TIMEOUT_MS
      const deadline = Date.now() + budget
      const timedOut = () => reply.code(400).send({ error: COPY_TIMEOUT_MESSAGE })
      let packet: string | null = null
      if (pick.engineSessionId && pick.turnStartedAt !== undefined) {
        const read = (deps.readPacket ?? readTurnPacket)(getEngine(pick.engine), target.path, pick.engineSessionId, pick.turnStartedAt)
        let timer: ReturnType<typeof setTimeout> | undefined
        const late = new Promise<typeof PACKET_LATE>((resolve) => { timer = setTimeout(() => resolve(PACKET_LATE), budget) })
        try {
          const r = await Promise.race([read, late])
          if (r === PACKET_LATE) {
            // A leitura que perdeu a corrida não pode virar recusa solta.
            read.catch(() => {})
            return timedOut()
          }
          packet = r
        } catch (err) {
          // Sem o pacote, a cópia responde só com o que já está fechado.
          req.log.warn({ err }, '[ask_agent] pacote do turno falhou')
        } finally {
          clearTimeout(timer)
        }
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) return timedOut()
      try {
        const { answer, takenAt } = await branch.answerAsCopy(target.id, pick.engine, question, { packet, timeoutMs: remaining,...(extra && {tabId:extra}) })
        // Quem perguntou é desconhecido (sem projeto de origem): a resposta volta,
        // mas não há a quem mandar a correção, então o aviso não sai.
        if (fromProject) {
          try {
            (extra ? deps.copyNoticesFor?.(extra) : deps.copyNotices)?.add(target.id, pick.engine, { from: fromLabel, question, answer })
          } catch (err) {
            // O aviso falhou, mas a resposta já existe: quem perguntou a recebe.
            req.log.error({ err }, '[ask_agent] aviso da cópia falhou')
          }
        }
        return { answer: copyAnswerText(target.name, hhmm(takenAt), answer) }
      } catch (err) {
        return reply.code(400).send({ error: copyErrorText(err) })
      }
    }

    // Offline: a pergunta fica guardada, o cartão pede ao operador para acordar o
    // alvo e a resposta chega depois, pelo aviso de resultado. Sem o terminal de
    // quem pergunta não há onde mostrar o cartão nem a quem responder: o erro de sempre.
    const enqueue = deps.enqueue?.()
    const offline = !pick && isOffline(deps.db, deps.manager, target.id, requested,requestedTabId)
    const origin = fromProject && (offline || waitForPeer || waitForLogin)
      ? originOf({ fromProjectId: fromProject.id, fromEngine: fromEngine ?? null,fromTabId }, true) : null
    if (enqueue && origin) {
      // O motor achado vai gravado: sem ele, a resposta que chega com o A fechado não teria a quem ir.
      const r = enqueue({ fromProjectId: origin.projectId, fromEngine: origin.engine, target, fromTabId, requestedTabId, requestedEngine: requested, text: question, kind: 'question', askLevel: decision.level })
      if (r.refused) return r
      const name = requested ? `${target.name} (${requested})` : target.name
      return { answer: offline ? offlineQuestionText(name, r.id)
        : `${name} is busy. Your question was queued as #${r.id}. The answer will reach you in a Claudinei message.` }
    }

    // Livre (ou sem sessão aceita, e o askAgent dá o erro de sempre): como sempre.
    if (waitForLogin) return reply.code(409).send({error:'codex_login_pending'})
    const drop = pick && !pick.busy ? answering.mark(pick.localId, decision.level) : undefined
    let failure: unknown
    try {
      const answer = await deps.manager.askAgent(target.id, fromLabel, question, undefined, { accept,tabId:requestedTabId })
      return { answer }
    } catch (err) {
      failure = err
      return reply.code(400).send({ error: (err as Error).message })
    } finally {
      if (pick && drop) release(pick.localId, drop, failure)
    }
  })
}

/** O mesmo prazo do ask_agent à sessão principal, contando a leitura do pacote. */
const COPY_TIMEOUT_MS = 120_000
/** A leitura do pacote que estourou o prazo inteiro. */
const PACKET_LATE = Symbol('packet-late')
const BUSY_TEXT = 'target agent is busy; try again shortly'
const UNDO_TEXT = 'target agent is busy (undo in progress); try again shortly'

/** As recusas da cópia em texto legível ao agente (as mensagens dos UserError são em português). */
const COPY_REFUSALS: Record<string, string> = {
  copy_busy: 'busy answering another question; retry later or use dispatch_task',
  // Kimi (pode escrever na pasta) e Codex sem turno fechado: falha como antes da cópia.
  copy_unsupported: BUSY_TEXT,
  no_conversation: BUSY_TEXT,
  undo_writing: UNDO_TEXT,
  rewind_in_progress: UNDO_TEXT,
  rewind_pending: UNDO_TEXT,
}

function copyErrorText(err: unknown): string {
  if (err instanceof UserError) return COPY_REFUSALS[err.code] ?? BUSY_TEXT
  const message = err instanceof Error ? err.message : String(err)
  if (message === COPY_TIMEOUT_MESSAGE) return message
  if (message === COPY_CLOSED_MESSAGE) return "target agent's session ended before the copy could answer; use dispatch_task instead"
  if (message === COPY_EMPTY_MESSAGE) return "the copy of the target's conversation returned no answer; retry later or use dispatch_task"
  return `the copy of the target's conversation could not answer: ${message}`
}

/** A hora local de um instante ISO, em HH:MM. */
function hhmm(iso: string): string {
  const d = new Date(iso)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
