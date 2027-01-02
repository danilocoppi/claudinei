import { createGroupsService } from '../groups.js'
import { createSchedulesStore } from '../schedules/store.js'
import { publicSession } from './execution-evidence.js'
import { registerConflicts } from './conflicts.js'
import { checkSelection, selectionError } from '../engine/selection.js'
import { editTab, tabImpact, migrated, ConversationActive, conflictDetail, createExtraTab, tabsFor, checkSession, isExtra, hasExtra } from '../tabs/store.js'
import { registerHistoryWindow } from './history-window.js'
import { DEFAULT_PERMISSION_MODE } from '../../../shared/engine-options.js'
import { hasPendingCodexWork } from '../engine/codex/rest.js'
import type { FastifyInstance } from 'fastify'
import type { SessionManager } from '../claude/manager.js'
import type { Db } from '../db.js'
import type { Config } from '../config.js'
import { PERMISSION_MODES, type PermissionMode } from '../claude/session.js'
import { createProjectsService } from '../projects.js'
import { createSettingsService } from '../settings.js'
import { canAccessProject, requireAdmin, requireProjectAccess } from '../auth/guards.js'
import { hasEngine, DEFAULT_ENGINE_ID, getEngine } from '../engine/index.js'
import { ownLatestThread, isSharedPath, sharingFolder } from '../project-threads.js'
import { sideThreadIds } from '../branch/side-threads.js'
import { forkPreviewPage } from '../branch/fork-source.js'
import { UserError, errorBody, fail } from '../user-error.js'
import { lastEventsOf, readPage, type HistoryResponse } from '../history-page.js'
import type { Engine } from '../engine/types.js'

/**
 * Máximo de eventos devolvidos pelo histórico/preview (os N mais recentes).
 * Transcripts reais passam de 30 MB / milhares de eventos — renderizar tudo
 * congela o navegador; o operador precisa do fim da conversa, não do começo.
 */
export const HISTORY_EVENT_LIMIT = 300
/** Teto do `limit` que o cliente pode pedir numa página. */
export const HISTORY_MAX_LIMIT = 500
const EMPTY_HISTORY: HistoryResponse = { events: [], before: 0, atStart: true }

/**
 * Inteiro decimal em `[min, max]` vindo da query string. Qualquer outra coisa
 * (vazio, fração, sinal, parâmetro repetido, que vira array) → null.
 */
export function parseIntIn(v: unknown, min: number, max: number): number | null {
  if (typeof v !== 'string' || !/^\d+$/.test(v)) return null
  const n = Number(v)
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null
}

/** `before` da query: ausente → undefined (até o fim); inválido → null. */
export function parseBefore(v: unknown): number | undefined | null {
  return v === undefined ? undefined : parseIntIn(v, 0, Number.MAX_SAFE_INTEGER)
}

/**
 * Conversa resolvida para cada prévia, por banco: a varredura da pasta pode ser
 * cara (no Codex, a árvore inteira de rollouts, síncrona) e a "mais recente"
 * pode mudar entre uma página e outra. A carga do fim (`refresh`) resolve de
 * novo; as páginas antigas e a busca reusam o que ela achou.
 */
const previaResolvida = new WeakMap<Db, Map<string, string | null>>()
/** Teto de prévias lembradas: sessões que nunca ganharam conversa não acumulam. */
const PREVIAS_MAX = 256

/**
 * A conversa cujo histórico a sessão mostra: a dela, ou — na prévia, sessão
 * iniciada com --continue que ainda não emitiu o init (só vem com a 1ª
 * mensagem) — a que ela vai DE FATO retomar, para o operador se
 * contextualizar. Null = nada a mostrar.
 *
 * `refresh`: carga do fim da conversa — a prévia é resolvida de novo. Sem ele
 * (página antiga, busca), vale a resolução da última carga.
 */
export function historyConversationId(
  db: Db, info: { tabId?: string; localId: string; projectId: number; engine: string; engineSessionId: string | null },
  projectPath: string, engine: Engine, opts: { refresh?: boolean } = {},
): string | null {
  let previas = previaResolvida.get(db)
  if (!previas) { previas = new Map(); previaResolvida.set(db, previas) }
  // Pasta e engine entram na chave: o terminal pode trocar de motor.
  const chave = `${info.localId}\u0000${info.engine}\u0000${projectPath}`
  if (info.engineSessionId) {
    // Ganhou a conversa própria: a prévia acabou.
    previas.delete(chave)
    return info.engineSessionId
  }
  const row = db.prepare('SELECT continue_latest FROM sessions WHERE local_id=?').get(info.localId) as any
  if (hasExtra(db,info.projectId,info.engine)) return row?.continue_latest ? ownLatestThread(db,info.projectId,info.engine,info.tabId) : null
  if (!row?.continue_latest) { previas.delete(chave); return null }
  if (!opts.refresh && previas.has(chave)) return previas.get(chave)!
  // Em pasta compartilhada, "a mais recente da pasta" pode ser a do terminal
  // vizinho — e a sessão não vai retomá-la. Sem conversa própria, vazio é a
  // resposta honesta. A conversa lateral aberta (a cópia do OpenCode fica no
  // storage até fechar) também nunca é "a mais recente".
  const id = isSharedPath(db, info.projectId)
    ? ownLatestThread(db, info.projectId, info.engine)
    : engine.latestConversationId(projectPath, sideThreadIds(db, info.engine))
  previas.delete(chave)
  previas.set(chave, id)
  if (previas.size > PREVIAS_MAX) previas.delete(previas.keys().next().value!)
  return id
}
export function registerSessionRoutes(app: FastifyInstance, deps: {
  db: Db
  manager: SessionManager
  config: Config
  /**
   * Necessário para encerrar uma sessão ABERTA NO TERMINAL: ela sai do mapa
   * `live` do manager quando vai para o PTY, então manager.stop() não a alcança.
   */
  terminalManager?: { closeAndWait(localId: string, timeoutMs?: number): Promise<void> }
  /** O operador subiu o terminal: ele recebe o que esperava na fila. Não pode lançar (a sessão já está de pé). */
  onTabsChanged?: (projectId:number)=>void
  onRemoved?: (projectId:number, engine:string, tabId:string)=>Promise<void>
  onStarted?: (projectId: number, engine: string, tabId?: string) => void
}) {
  const projects = createProjectsService(deps.db)
  const settings = createSettingsService(deps.db)

  // Resolve a sessão e barra acesso a projeto fora da lista do usuário.
  const guardSession = (req: any, reply: any, localId: string) => {
    const info = deps.manager.get(localId)
    if (!info) { reply.code(404).send(fail('session_not_found', 'sessão não existe')); return undefined }
    if (!requireProjectAccess(req, reply, info.projectId)) return undefined
    // A aba removida só pode ser consultada, nunca reativada.
    if (req.method==='GET' && info.tabId && req.query?.tabId===info.tabId && info.extraTab &&
      deps.db.prepare("SELECT 1 FROM terminal_tabs WHERE tab_id=? AND state='removed'").get(info.tabId)) return info
    try {
      checkSession(deps.db,info,{...req.query,...req.body},req.method !== 'GET')
    } catch (err) { reply.code(409).send(errorBody(err)); return }
    return info
  }

  app.get('/api/sessions/silent', async (req) =>
    deps.manager.silentSessions().filter(s => canAccessProject(req.authUser,s.projectId)))

  app.get('/api/sessions', async (req) => deps.manager.list().filter((s) => canAccessProject(req.authUser, s.projectId)).map(s=>publicSession(s,projects)))

  // Lista de slash commands instalados (capturada de eventos init e persistida),
  // para o autocomplete do chat estar disponível já no carregamento da página.
  app.get('/api/slash-commands', async () => settings.getSlashCommands())

  // A preferência vale para todos. Só o admin recebe o total de falhas.
  const compactState = (admin: boolean) => {
    const pct = settings.getAutoCompactPct()
    const failed = admin && deps.manager.compactFailures
    return { pct: pct ?? 0, ...(pct === null && { native: true }), ...(failed && { failed }) }
  }
  app.get('/api/auto-compact', async (req) => compactState(!req.authUser || (req.authUser.kind === 'user' && req.authUser.isAdmin)))
  app.put('/api/auto-compact', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    const { pct, native } = (req.body ?? {}) as { pct?: unknown; native?: unknown }
    if (typeof pct !== 'number' || !Number.isInteger(pct) || pct < 0 || pct > 95 ||
        (native !== undefined && (typeof native !== 'boolean' || (native && pct !== 0)))) {
      return reply.code(400).send({ error: 'pct deve ser 0 (desligado ou nativo) ou um inteiro de 1 a 95' })
    }
    if (native) deps.db.prepare("DELETE FROM settings WHERE key='autoCompactPct'").run()
    else settings.set('autoCompactPct', String(pct))
    await deps.manager.syncAutoCompact()
    return compactState(true)
  })

  // Alerta de contexto: faixas em tokens absolutos, globais da instalação. Cada
  // faixa cruzada avisa uma vez — o front pinta o medidor e mostra a faixa; nada
  // compacta sozinho. Lista vazia desliga. Salvas como JSON em `ctxAlertSteps`;
  // sem ela, migra os dois limites antigos (warn/danger, 0 = desligado). PUT é
  // admin-only.
  const DEFAULT_STEPS = [200_000, 400_000, 600_000]
  const MAX_STEPS = 6
  const validSteps = (v: unknown): v is number[] =>
    Array.isArray(v) && v.length <= MAX_STEPS && new Set(v).size === v.length &&
    v.every((n) => typeof n === 'number' && Number.isInteger(n) && n > 0)
  const ctxLimit = (key: string, fallback: number): number => {
    const raw = settings.get(key)
    const v = Number(raw)
    return !raw || !Number.isInteger(v) || v < 0 ? fallback : v
  }
  const contextAlert = (): { steps: number[] } => {
    const raw = settings.get('ctxAlertSteps')
    if (raw) {
      try {
        const v: unknown = JSON.parse(raw)
        if (validSteps(v)) return { steps: [...v].sort((a, b) => a - b) }
      } catch { /* salvo corrompido: cai na migração/padrão */ }
    }
    if (settings.get('ctxWarnTokens') || settings.get('ctxDangerTokens')) {
      const old = [ctxLimit('ctxWarnTokens', 200_000), ctxLimit('ctxDangerTokens', 400_000)]
      return { steps: [...new Set(old.filter((n) => n > 0))].sort((a, b) => a - b) }
    }
    return { steps: DEFAULT_STEPS }
  }
  // As leituras individuais continuam filtrando os projetos de usuários restritos.
  app.get('/api/initial-panel', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    reply.header('Cache-Control', 'no-store')
    const groups = createGroupsService(deps.db)
    return {
      projects: projects.list(), groups: groups.list(), sectors: groups.listSectors(),
      schedules: createSchedulesStore(deps.db, { dir: deps.config.schedulesDir }).list(),
      'slash-commands': settings.getSlashCommands(), 'context-alert': contextAlert(),
    }
  })
  app.get('/api/context-alert', async () => contextAlert())
  app.put('/api/context-alert', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    const { steps } = (req.body ?? {}) as { steps?: unknown }
    if (!validSteps(steps)) {
      return reply.code(400).send(fail('context_alert_invalid', `steps deve ser uma lista de até ${MAX_STEPS} inteiros > 0, sem repetidos`))
    }
    settings.set('ctxAlertSteps', JSON.stringify([...steps].sort((a, b) => a - b)))
    return contextAlert()
  })

  for(const engine of ['codex','kimi','opencode']){
    const key=engine+'RestMinutes'
    const current=()=>engine==='codex'?settings.getCodexRestMinutes():Number(settings.get(key)??15)
    const endpoint='/api/'+engine+'-auto-rest'
    let restTimer: ReturnType<typeof setInterval> | undefined
    function scheduleRest(minutes: number) {
      clearInterval(restTimer)
      if (!minutes) return
      const enabledAt = Date.now()
      restTimer = setInterval(() => {
        void deps.manager.restIdleCodex(minutes, enabledAt, engine).catch(err => console.warn('[auto-rest]', err))
      }, 60_000)
      restTimer.unref()
    }
    scheduleRest(current())
    app.addHook('onClose', async () => { clearInterval(restTimer) })
    app.get(endpoint, async (req, reply) => {
      if (!requireAdmin(req, reply)) return
      return { minutes: current() }
    })
    app.put(endpoint, async (req, reply) => {
      if (!requireAdmin(req, reply)) return
      const minutes = (req.body as { minutes?: number })?.minutes
      if (typeof minutes !== 'number' || ![0, 15, 30, 60, 120].includes(minutes)) {
        return reply.code(400).send({ error: 'invalid_minutes' })
      }
      settings.set(key, String(minutes))
      scheduleRest(minutes)
      return { minutes }
    })
  }

  // Prazo dos cartões de permissão: minutos até o pedido sem resposta ser negado
  // sozinho. Global da instalação, como o auto-compact; a sessão o lê a cada
  // pedido novo. PUT é admin-only.
  app.get('/api/permission-timeout', async () => ({ minutes: settings.getPermissionTimeoutMin() }))
  app.put('/api/permission-timeout', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    const minutes = (req.body as { minutes?: unknown })?.minutes
    if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 120) {
      return reply.code(400).send(fail('permission_timeout_invalid', 'minutes deve ser um inteiro de 1 a 120'))
    }
    settings.set('permissionTimeoutMinutes', String(minutes))
    return { minutes }
  })

  app.get('/api/projects/:id/tabs', async (req,reply) => {
    const id = Number((req.params as {id:string}).id)
    if (!requireProjectAccess(req,reply,id)) return
    const folder = new Set(sharingFolder(deps.db,id))
    const active = deps.manager.list().filter(s => folder.has(s.projectId) && !['dead','stopped'].includes(s.status))
    return tabsFor(deps.db,id).filter(t => t.state !== 'removed').map(t => {
      Object.assign(t,{extra:isExtra(deps.db,t.tabId),...(settings.get('hiddenTab:'+t.tabId) && {hidden:true})})
      if (active.some(s => s.tabId !== t.tabId)) {
        Object.assign(t,{warning:{code:'shared_worktree', suggestWorktree:true,
          message:'Outra aba usa esta pasta. Use um worktree para separar as alterações.'}})
      }
      if (!t.live) return t
      const info = deps.manager.get(t.live.localId)
      return info ? {...t,live:{...t.live,engineSessionId:info.engineSessionId}} : t
    })
  })

  app.patch('/api/projects/:id/tabs/:tabId', async (req,reply)=>{
    const {id,tabId}=req.params as {id:string;tabId:string}
    if (!requireAdmin(req,reply) || !requireProjectAccess(req,reply,Number(id))) return
    if(!editTab(deps.db,Number(id),tabId,req.body ?? {}))
      return reply.code(409).send(fail('tab_unavailable','Confira o nome e a posição da aba.'))
    deps.onTabsChanged?.(Number(id))
    return reply.code(204).send()
  })

  app.get('/api/projects/:id/tabs/:tabId/impact',async(req,reply)=>{
    const {id,tabId}=req.params as {id:string;tabId:string}
    if (!requireAdmin(req,reply) || !requireProjectAccess(req,reply,Number(id))) return
    return tabImpact(deps.db,Number(id),tabId) ?? reply.code(409).send(fail('tab_unavailable','Aba indisponível.'))
  })

  app.delete('/api/projects/:id/tabs/:tabId', async (req,reply) => {
    const {id,tabId} = req.params as {id:string;tabId:string}
    if (!requireAdmin(req,reply) || !requireProjectAccess(req,reply,Number(id))) return
    // A reserva e o histórico ficam. A mesma condição que o claimTab usa
    // impede remoção concorrente de um processo vivo (inclusive Raw).
    const removed = migrated(deps.db) && deps.db.transaction(()=>{
      const row = deps.db.prepare(`UPDATE terminal_tabs SET state='removed'
      WHERE project_id=? AND tab_id=? AND is_default=0 AND state='stopped' RETURNING engine`).get(Number(id),tabId) as {engine:string}|undefined
      if(row) deps.db.prepare('UPDATE schedules SET enabled=0,next_run_at=NULL WHERE tab_id=? AND project_id=?').run(tabId,Number(id))
      return row
    })()
    if (!removed)
      return reply.code(409).send(fail('tab_unavailable','Somente uma aba extra parada pode ser removida.'))
    deps.onTabsChanged?.(Number(id))
    await deps.onRemoved?.(Number(id),removed.engine,tabId)
    return reply.code(204).send()
  })

  app.post('/api/projects/:id/tabs', async (req,reply) => {
    const id = Number((req.params as {id:string}).id)
    if (!requireAdmin(req,reply) || !requireProjectAccess(req,reply,id)) return
    const {engine,name,model,effort,catalogRevision} = (req.body ?? {}) as {engine:string; name:string; catalogRevision?:string; model?:string; effort?:string}
    if (!hasEngine(engine) || !projects.get(id)) return reply.code(400).send({error:'invalid_target'})
    try { checkSelection(engine, { model, effort, catalogRevision }) }
    catch (err) { return reply.code(400).send(errorBody(err)) }
    try {
      // Os IDs removidos ficam reservados, inclusive depois de apagar o projeto.
      if (deps.config.extraTabs && migrated(deps.db) &&
          (req.body as {confirmLegacyRisk?:unknown}).confirmLegacyRisk !== true &&
          !deps.db.prepare('SELECT 1 FROM terminal_tabs WHERE is_default=0 LIMIT 1').get()) {
        return reply.code(409).send(fail('tab_confirm_legacy',
          'Depois de criar a primeira aba extra, voltar a uma versão antiga do Claudinei pode misturar conversas.'))
      }
      const tab=createExtraTab(deps.db,id,engine,name,deps.config.extraTabs,model,effort)
      deps.onTabsChanged?.(id)
      return reply.code(201).send(tab)
    }
    catch (err) { return reply.code(409).send(errorBody(err)) }
  })

  app.post('/api/projects/:id/sessions', async (req, reply) => {
    const project = projects.get(Number((req.params as { id: string }).id))
    if (!project) return reply.code(404).send(fail('project_not_found', 'projeto não existe'))
    if (!requireProjectAccess(req, reply, project.id)) return
    const body = (req.body ?? {}) as { catalogRevision?:string; tabId?: string; continueConversation?: boolean; permissionMode?: string; model?: string; effort?: string; engine?: string }
    const engine = body?.engine ?? DEFAULT_ENGINE_ID
    if (!hasEngine(engine)) return reply.code(400).send({ error: 'unknown_engine' })
    const model = body.model
    const permissionMode = body?.permissionMode && PERMISSION_MODES.has(body.permissionMode)
      ? (body.permissionMode as PermissionMode)
      : DEFAULT_PERMISSION_MODE
    try {
      if (body.catalogRevision !== undefined) checkSelection(engine,body)
      const started = deps.manager.start(project, {
        ...(body.tabId !== undefined && {tabId:body.tabId}),
        continueLatest: body?.continueConversation ?? true,
        permissionMode,
        model, effort: body.effort,
        engine,
      })
      deps.onStarted?.(started.projectId, started.engine, started.extraTab ? started.tabId : undefined)
      return reply.code(201).send(publicSession(started,projects))
    } catch (err) {
      if (err instanceof ConversationActive) return reply.code(409).send(conflictDetail(err.owner,id=>canAccessProject(req.authUser,id)))
      return reply.code(selectionError(err) ? 400 : 409).send(errorBody(err))
    }
  })

  app.patch('/api/sessions/:localId/options', async (req, reply) => {
    const { localId } = req.params as { localId: string }
    const info = guardSession(req, reply, localId)
    if (!info) return
    const body = (req.body ?? {}) as { catalogRevision?:string; model?: string; permissionMode?: string; effort?: string; acp?:{id:string;value:string}; contextCap?:number }
    if (body.contextCap !== undefined && (!getEngine(info.engine).capabilities().contextManagement ||
        ![0, 32000, 64000, 128000, 256000].includes(body.contextCap)))
      return reply.code(400).send({error:'invalid_context_cap'})
    const model = body.model
    if (body.permissionMode !== undefined && !PERMISSION_MODES.has(body.permissionMode)) {
      return reply.code(400).send({ error: 'modo de permissão inválido' })
    }
    try {
      if (body.catalogRevision !== undefined && (body.model !== undefined || body.effort !== undefined))
        checkSelection(info.engine,{catalogRevision:body.catalogRevision,model:model ?? info.model,effort:body.effort ?? info.effort})
      return publicSession(await deps.manager.setSessionOptions(localId, { model, permissionMode: body.permissionMode as PermissionMode | undefined, effort: body.effort, acp: body.acp, contextCap:body.contextCap }),projects)
    } catch (err) {
      if (err instanceof ConversationActive) return reply.code(409).send(conflictDetail(err.owner,id=>canAccessProject(req.authUser,id)))
      return reply.code(400).send(errorBody(err))
    }
  })

  app.post('/api/sessions/:localId/rest', async (req, reply) => {
    const { localId } = req.params as { localId: string }
    const info = guardSession(req, reply, localId)
    if (!info) return
    const p = info.projectId
    const blocked = () => reply.code(409).send({error:'O terminal tem trabalho pendente ou ainda não pode entrar em repouso.'})
    if (!getEngine(info.engine).chat?.rest || info.acpOptions?.resume===false || !info.engineSessionId || info.status !== 'idle' ||
        hasPendingCodexWork(deps.db, p, info.tabId, info.engine)) return blocked()
    try { await deps.manager.rest(localId) } catch { return blocked() }
    const rested = deps.manager.get(localId)
    return rested && publicSession(rested,projects)
  })

  app.post('/api/sessions/:localId/stop', async (req, reply) => {
    const { localId } = req.params as { localId: string }
    const info = guardSession(req, reply, localId)
    if (!info) return
    // No terminal quem segura o processo é o PTY: a sessão saiu do `live` ao ser
    // aberta lá, e manager.stop() (que só olha o `live`) virava um no-op
    // silencioso — o ⏻ não fazia nada. Fechar o PTY dispara o onExit, que já
    // marca a sessão como stopped e avisa os clientes.
    if (info.status === 'in_terminal' && deps.terminalManager) {
      await deps.terminalManager.closeAndWait(localId)
      return reply.code(204).send()
    }
    try {
      await deps.manager.stop(localId)
      if (deps.manager.get(localId)?.status === 'in_terminal') await deps.terminalManager?.closeAndWait(localId)
    } catch (err) {
      if (err instanceof UserError) return reply.code(409).send(errorBody(err))
      throw err
    }
    return reply.code(204).send()
  })

  // Parar UM subagente de background (o ✕ do chip na faixa de subagentes), sem
  // derrubar a sessão nem os outros subagentes.
  app.post('/api/sessions/:localId/tasks/:taskId/stop', async (req, reply) => {
    const { localId, taskId } = req.params as { localId: string; taskId: string }
    if (!guardSession(req, reply, localId)) return
    await deps.manager.stopBackgroundTask(localId, taskId)
    return reply.code(204).send()
  })

  // Reautenticação do Claude sem sair da web: `startAuth` devolve as URLs do
  // fluxo OAuth e `completeAuth` fecha com o código que o operador trouxe.
  app.post('/api/sessions/:localId/auth/start', async (req, reply) => {
    const { localId } = req.params as { localId: string }
    if (!guardSession(req, reply, localId)) return
    try {
      return await deps.manager.startAuth(localId)
    } catch (err) {
      return reply.code(400).send(errorBody(err))
    }
  })

  app.post('/api/sessions/:localId/auth/complete', async (req, reply) => {
    const { localId } = req.params as { localId: string }
    if (!guardSession(req, reply, localId)) return
    const code = (req.body as { code?: unknown })?.code
    if (typeof code !== 'string' || !code.trim()) return reply.code(400).send({ error: 'código ausente' })
    try {
      await deps.manager.completeAuth(localId, code.trim())
      return reply.code(204).send()
    } catch (err) {
      return reply.code(400).send(errorBody(err))
    }
  })

  app.post('/api/sessions/:localId/revive', async (req, reply) => {
    const { localId } = req.params as { localId: string }
    if (!guardSession(req, reply, localId)) return
    try {
      const revived = deps.manager.revive(localId)
      deps.onStarted?.(revived.projectId, revived.engine, revived.extraTab ? revived.tabId : undefined)
      return publicSession(revived,projects)
    } catch (err) {
      if (err instanceof ConversationActive) return reply.code(409).send(conflictDetail(err.owner,id=>canAccessProject(req.authUser,id)))
      return reply.code(400).send(errorBody(err))
    }
  })

  registerConflicts(app, deps)
  registerHistoryWindow(app, deps, { guardSession, historyConversationId, parseIntIn })

  app.get('/api/sessions/:localId/history', async (req, reply) => {
    const { localId } = req.params as { localId: string }
    const info = guardSession(req, reply, localId)
    if (!info) return
    const query = req.query as Record<string, unknown>
    const before = parseBefore(query.before)
    if (before === null) return reply.code(400).send(fail('invalid_before', 'before deve ser um inteiro não negativo'))
    const limit = query.limit === undefined ? HISTORY_EVENT_LIMIT : parseIntIn(query.limit, 1, HISTORY_MAX_LIMIT)
    if (limit === null) return reply.code(400).send(fail('invalid_limit', `limit deve ser um inteiro de 1 a ${HISTORY_MAX_LIMIT}`, { max: HISTORY_MAX_LIMIT }))
    const project = projects.get(info.projectId)
    if (!project) return EMPTY_HISTORY
    const engine = getEngine(info.engine as string)
    try {
      const preview = await forkPreviewPage(deps.db, info, project.path, before, limit)
      if (preview) return preview
      const id = historyConversationId(deps.db, info, project.path, engine, { refresh: before === undefined })
      if (!id) return EMPTY_HISTORY
      return lastEventsOf(await readPage(engine, project.path, id, { before, minItems: limit }), limit)
    } catch (err) {
      // Erro de leitura não é "começo da conversa": a tela mostraria o fim
      // como se fosse tudo, e o que vem antes ficaria inalcançável sem aviso.
      // O Fastify roda sem logger (`req.log` é mudo): o erro vai ao console.
      console.error(`[histórico] falha ao ler o histórico de ${localId}`, err)
      return reply.code(500).send(fail('history_read_failed', 'não foi possível ler o histórico da conversa'))
    }
  })
}
