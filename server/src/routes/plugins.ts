import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'
import type { Db } from '../db.js'
import { createProjectsService } from '../projects.js'
import { requireProjectAccess } from '../auth/guards.js'
import { errorBody, fail, UserError } from '../user-error.js'
import { ensureUsageSchema, PLUGIN_USES_SINCE } from '../usage-index/store.js'
import { listProjectPlugins, type RunFn } from '../plugins/catalog.js'
import { classifyPlugin, projectPluginUsage } from '../plugins/rules.js'
import { createPluginAnalysisStore, type PluginAnalysis } from '../plugins/store.js'
import { applyPluginOverrides, settingsLocalNotIgnored } from '../plugins/apply.js'
import { askAgent, buildAgentPrompt, type AgentLang } from '../plugins/agent.js'

export interface PluginRouteDeps {
  db: Db
  claudeBin: string
  /** `~/.claude` (ou o CLAUDE_CONFIG_DIR): de onde vem o `settings.json` global. */
  claudeConfigDir: string
  now?: () => Date
  /** Troca o `execFile` do `claude plugin list` (testes). */
  run?: RunFn
  /** Args antes dos do `claude -p` (testes: o script do binário falso). */
  agentPrefixArgs?: string[]
  agentTimeoutMs?: number
}

const LANGS: readonly AgentLang[] = ['pt-BR', 'en', 'es']

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Análise de plugins por projeto (item "Analisar plugins" do ⋯ do terminal): o uso real de
 * cada plugin ligado no global, a sugestão por regra e a gravação do desligamento no
 * `.claude/settings.local.json` do projeto; e os instalados e desligados no global, que podem
 * ser ligados só neste projeto (docs/superpowers/specs/2026-12-10-perfil-projeto-design.md). Ver docs/superpowers/specs/2026-12-07-analise-plugins-design.md.
 */
export function registerPluginRoutes(app: FastifyInstance, deps: PluginRouteDeps): void {
  const projects = createProjectsService(deps.db)
  const store = createPluginAnalysisStore(deps.db)
  ensureUsageSchema(deps.db)
  const now = deps.now ?? (() => new Date())
  const globalSettingsPath = join(deps.claudeConfigDir, 'settings.json')
  const backfillStmt = deps.db.prepare(`SELECT COUNT(*) AS total, SUM(plugin_v >= ?) AS done FROM usage_index_files WHERE engine = 'claude'`)
  const backfill = () => {
    const r = backfillStmt.get(PLUGIN_USES_SINCE) as { total: number; done: number | null }
    return { done: r.done ?? 0, total: r.total }
  }

  async function globallyEnabled(): Promise<string[]> {
    try {
      const s: unknown = JSON.parse(await fsp.readFile(globalSettingsPath, 'utf8'))
      const map = isObject(s) && isObject(s.enabledPlugins) ? s.enabledPlugins : {}
      return Object.keys(map).filter((id) => map[id] === true)
    } catch { return [] }
  }

  /** O projeto do `:id`, já com o acesso conferido; responde 400/403/404 e devolve null. */
  const projectOf = (req: FastifyRequest, reply: FastifyReply) => {
    const id = Number((req.params as { id: string }).id)
    if (!Number.isSafeInteger(id) || id <= 0) { reply.code(400).send({ error: 'id inválido' }); return null }
    if (!requireProjectAccess(req, reply, id)) return null
    const project = projects.get(id)
    if (!project) { reply.code(404).send(fail('project_not_found', 'projeto não existe')); return null }
    return project
  }

  app.get('/api/projects/:id/plugin-analysis', async (req, reply) => {
    const project = projectOf(req, reply)
    if (!project) return
    return { analysis: store.get(project.id), backfill: backfill() }
  })

  app.post('/api/projects/:id/plugin-analysis', async (req, reply) => {
    const project = projectOf(req, reply)
    if (!project) return
    try {
      const plugins = await listProjectPlugins(project.path, { claudeBin: deps.claudeBin, globalSettingsPath, run: deps.run })
      const at = now()
      const usage = projectPluginUsage(deps.db, project, projects.list(), at)
      const bf = backfill()
      const done = bf.done >= bf.total
      const analysis: PluginAnalysis = {
        analyzedAt: at.toISOString(),
        projectSessions: usage.sessions,
        backfill: bf,
        items: plugins.map((p) => {
          const u = usage.byPlugin[p.name]
          return { plugin: p, usage: u ?? null, rule: classifyPlugin(p, u, usage.sessions, done) }
        }),
      }
      store.save(project.id, analysis)
      return analysis
    } catch (e) {
      if (e instanceof UserError) return reply.code(502).send(errorBody(e))
      throw e
    }
  })

  // Uma opinião por projeto de cada vez: cada uma é um processo `claude -p`.
  const asking = new Set<number>()
  app.post('/api/projects/:id/plugin-analysis/agent', async (req, reply) => {
    const project = projectOf(req, reply)
    if (!project) return
    const lang = (req.body as { lang?: unknown } | undefined)?.lang
    if (!LANGS.includes(lang as AgentLang)) return reply.code(400).send(fail('lang_invalid', 'lang deve ser pt-BR, en ou es'))
    const analysis = store.get(project.id)
    if (!analysis) return reply.code(409).send(fail('analysis_missing', 'rode a análise antes de pedir a opinião do agente'))
    if (asking.has(project.id)) return reply.code(409).send(fail('agent_busy', 'já há uma opinião do agente em andamento para este terminal'))
    asking.add(project.id)
    try {
      const group = project.groupId != null
        ? (deps.db.prepare('SELECT name FROM project_groups WHERE id = ?').get(project.groupId) as { name: string } | undefined)?.name
        : undefined
      const prompt = buildAgentPrompt({ name: project.name, group, path: project.path }, analysis, lang as AgentLang)
      const ids = analysis.items.filter((i) => i.rule !== 'protected').map((i) => i.plugin.id)
      const { verdicts, tokens } = await askAgent(prompt, ids, { claudeBin: deps.claudeBin, prefixArgs: deps.agentPrefixArgs, timeoutMs: deps.agentTimeoutMs })
      const byId = new Map(verdicts.map((v) => [v.id, v]))
      // A análise pode ter sido refeita enquanto o agente pensava: grava sobre a mais recente.
      const latest = store.get(project.id) ?? analysis
      const saved: PluginAnalysis = {
        ...latest,
        agentAskedAt: now().toISOString(),
        agentTokens: tokens,
        items: latest.items.map((i) => {
          const v = byId.get(i.plugin.id)
          return v ? { ...i, agent: { verdict: v.verdict, reason: v.reason } } : i
        }),
      }
      store.save(project.id, saved)
      return saved
    } catch (e) {
      if (e instanceof UserError) return reply.code(502).send(errorBody(e))
      throw e
    } finally {
      asking.delete(project.id)
    }
  })

  app.post('/api/projects/:id/plugin-analysis/apply', async (req, reply) => {
    const project = projectOf(req, reply)
    if (!project) return
    const analysis = store.get(project.id)
    if (!analysis) return reply.code(409).send(fail('analysis_missing', 'rode a análise antes de aplicar'))
    const body = req.body as { disabled?: unknown; enabled?: unknown } | undefined
    const disabled = body?.disabled
    const enabled = body?.enabled
    // Só os plugins desta análise, ainda ligados no global e não protegidos: um override que a
    // pessoa pôs à mão num protegido, ou num plugin ligado depois da análise, fica como está.
    const global = await globallyEnabled()
    const touchable = analysis.items
      .filter((i) => i.rule !== 'protected' && i.rule !== 'globally_off' && global.includes(i.plugin.id))
      .map((i) => i.plugin.id)
    if (!Array.isArray(disabled) || !disabled.every((id) => typeof id === 'string' && touchable.includes(id))) {
      return reply.code(400).send(fail('plugins_invalid', 'disabled deve listar só plugins da análise, ligados no global e não protegidos'))
    }
    // Os desligados no global que esta análise listou e que o global ainda não ligou. Sem
    // `enabled` no corpo (cliente antigo), as chaves deles ficam como estão.
    const offTouchable = analysis.items
      .filter((i) => i.rule === 'globally_off' && !global.includes(i.plugin.id))
      .map((i) => i.plugin.id)
    if (enabled !== undefined && (!Array.isArray(enabled) || !enabled.every((id) => typeof id === 'string' && offTouchable.includes(id)))) {
      return reply.code(400).send(fail('plugins_invalid', 'enabled deve listar só plugins da análise desligados no global'))
    }
    try {
      await applyPluginOverrides(project.path, touchable, disabled as string[],
        enabled === undefined ? undefined : { managed: offTouchable, enabled: enabled as string[] })
    } catch (e) {
      if (e instanceof UserError) return reply.code(409).send(errorBody(e))
      throw e
    }
    const saved: PluginAnalysis = {
      ...analysis,
      appliedAt: now().toISOString(),
      applied: disabled as string[],
      ...(enabled !== undefined ? { appliedEnabled: enabled as string[] } : {}),
      gitignoreWarning: await settingsLocalNotIgnored(project.path),
    }
    store.save(project.id, saved)
    return saved
  })
}
