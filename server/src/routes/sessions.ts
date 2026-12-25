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
import { ownLatestThread, isSharedPath } from '../project-threads.js'
import { sideThreadIds } from '../branch/side-threads.js'
import { forkPreviewPage } from '../branch/fork-source.js'
import { errorBody, fail } from '../user-error.js'
import { lastEventsOf, readPage, type HistoryResponse } from '../history-page.js'
import type { Engine } from '../engine/types.js'

// Níveis persistíveis do effort ('auto' limpa; 'ultracode' é por sessão — o front não persiste).
// Vão ao argv/config da engine no relaunch, então allowlist estrita — mas
// específica da engine: ultra do Codex não é ultracode do Claude.
function isValidEffort(engine: string, effort: string): boolean {
  return effort === 'auto' || getEngine(engine).capabilities().efforts.includes(effort)
}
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
  db: Db, info: { localId: string; projectId: number; engine: string; engineSessionId: string | null },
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
// Nomes completos (ex.: claude-fable-5, claude-haiku-4-5-20251001): charset
// estrito — vai ao argv do claude, então nada de metachars.
const FULL_MODEL_RE = /^claude-[a-z0-9-]+$/

// Modelo válido = id declarado nas capabilities DA ENGINE da sessão ('' = Padrão,
// limpa o model salvo). Cada engine tem seus ids (kimi-code/k3, gpt-5.6-sol...) —
// validar contra o allowlist do Claude descartava o model das outras engines
// silenciosamente. Claude aceita também o nome completo (claude-*) por compat com
// clientes da API. Valor inválido → undefined ("não toca" no PATCH / vira Padrão
// no POST) — defesa: o model vai ao argv da engine.
function sanitizeModel(engineId: string, model: string | undefined): string | undefined {
  if (model === undefined || model === '') return model
  if (getEngine(engineId).capabilities().models.includes(model)) return model
  if (engineId === DEFAULT_ENGINE_ID && FULL_MODEL_RE.test(model)) return model
  return undefined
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
  onStarted?: (projectId: number, engine: string) => void
}) {
  const projects = createProjectsService(deps.db)
  const settings = createSettingsService(deps.db)

  // Resolve a sessão e barra acesso a projeto fora da lista do usuário.
  const guardSession = (req: any, reply: any, localId: string) => {
    const info = deps.manager.get(localId)
    if (!info) { reply.code(404).send(fail('session_not_found', 'sessão não existe')); return undefined }
    if (!requireProjectAccess(req, reply, info.projectId)) return undefined
    return info
  }

  app.get('/api/sessions/silent', async (req) =>
    deps.manager.silentSessions().filter(s => canAccessProject(req.authUser,s.projectId)))

  app.get('/api/sessions', async (req) => deps.manager.list().filter((s) => canAccessProject(req.authUser, s.projectId)))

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

  // Global, desligado por padrão. Sem timer até o admin habilitar.
  let restTimer: ReturnType<typeof setInterval> | undefined
  function scheduleRest(minutes: number) {
    clearInterval(restTimer)
    if (!minutes) return
    const enabledAt = Date.now()
    restTimer = setInterval(() => {
      void deps.manager.restIdleCodex(minutes, enabledAt).catch(err => console.warn('[codex-rest]', err))
    }, 60_000)
    restTimer.unref()
  }
  scheduleRest(settings.getCodexRestMinutes())
  app.addHook('onClose', async () => { clearInterval(restTimer) })
  app.get('/api/codex-auto-rest', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    return { minutes: settings.getCodexRestMinutes() }
  })
  app.put('/api/codex-auto-rest', async (req, reply) => {
    if (!requireAdmin(req, reply)) return
    const minutes = (req.body as { minutes?: number })?.minutes
    if (typeof minutes !== 'number' || ![0, 15, 30, 60, 120].includes(minutes)) {
      return reply.code(400).send({ error: 'invalid_minutes' })
    }
    settings.set('codexRestMinutes', String(minutes))
    scheduleRest(minutes)
    return { minutes }
  })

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

  app.post('/api/projects/:id/sessions', async (req, reply) => {
    const project = projects.get(Number((req.params as { id: string }).id))
    if (!project) return reply.code(404).send(fail('project_not_found', 'projeto não existe'))
    if (!requireProjectAccess(req, reply, project.id)) return
    const body = (req.body ?? {}) as { continueConversation?: boolean; permissionMode?: string; model?: string; engine?: string }
    const engine = body?.engine ?? DEFAULT_ENGINE_ID
    if (!hasEngine(engine)) return reply.code(400).send({ error: 'unknown_engine' })
    // Defesa: model vai ao argv da engine — só aceita id das capabilities dela
    // ('' = Padrão, equivale a não mandar model na criação).
    const model = sanitizeModel(engine, body?.model) || undefined
    if (engine === 'codex' && body.model && !model) return reply.code(400).send(fail('model_unavailable', 'Modelo indisponível no catálogo do Codex. Atualize a página e escolha outro modelo.'))
    const permissionMode = body?.permissionMode && PERMISSION_MODES.has(body.permissionMode)
      ? (body.permissionMode as PermissionMode)
      : DEFAULT_PERMISSION_MODE
    try {
      const started = deps.manager.start(project, {
        continueLatest: body?.continueConversation ?? true,
        permissionMode,
        model,
        engine,
      })
      deps.onStarted?.(started.projectId, started.engine)
      return reply.code(201).send(started)
    } catch (err) {
      return reply.code(409).send(errorBody(err))
    }
  })

  app.patch('/api/sessions/:localId/options', async (req, reply) => {
    const { localId } = req.params as { localId: string }
    const info = guardSession(req, reply, localId)
    if (!info) return
    const body = (req.body ?? {}) as { model?: string; permissionMode?: string; effort?: string; contextCap?:number }
    if (body.contextCap !== undefined && (!getEngine(info.engine).capabilities().contextManagement ||
        ![0, 32000, 64000, 128000, 256000].includes(body.contextCap)))
      return reply.code(400).send({error:'invalid_context_cap'})
    // '' explícito = voltar ao Padrão (limpa o model); inválido = não toca.
    const model = sanitizeModel(info.engine as string, body.model)
    if (info.engine === 'codex' && body.model && !model) return reply.code(400).send(fail('model_unavailable', 'Modelo indisponível no catálogo do Codex. Atualize a página e escolha outro modelo.'))
    if (body.permissionMode !== undefined && !PERMISSION_MODES.has(body.permissionMode)) {
      return reply.code(400).send({ error: 'modo de permissão inválido' })
    }
    if (body.effort !== undefined && !isValidEffort(info.engine, body.effort)) {
      return reply.code(400).send({ error: 'nível de effort inválido' })
    }
    try {
      return await deps.manager.setSessionOptions(localId, { model, permissionMode: body.permissionMode as PermissionMode | undefined, effort: body.effort, contextCap:body.contextCap })
    } catch (err) {
      return reply.code(400).send(errorBody(err))
    }
  })

  app.post('/api/sessions/:localId/rest', async (req, reply) => {
    const { localId } = req.params as { localId: string }
    const info = guardSession(req, reply, localId)
    if (!info) return
    const p = info.projectId
    const blocked = () => reply.code(409).send({error:'O terminal tem trabalho pendente ou ainda não pode entrar em repouso.'})
    if (info.engine !== 'codex' || !info.engineSessionId || info.status !== 'idle' ||
        hasPendingCodexWork(deps.db, p)) return blocked()
    try { await deps.manager.rest(localId) } catch { return blocked() }
    return deps.manager.get(localId)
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
    await deps.manager.stop(localId)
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
      deps.onStarted?.(revived.projectId, revived.engine)
      return revived
    } catch (err) {
      return reply.code(400).send(errorBody(err))
    }
  })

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
