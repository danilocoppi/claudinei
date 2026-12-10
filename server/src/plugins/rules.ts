import type { Db } from '../db.js'
import { matchProject } from '../usage-index/report.js'
import type { PluginInfo } from './catalog.js'

/**
 * Regras da análise de plugins (decididas pelo Danilo em 07/12/2026). Só o uso real conta:
 * servem para qualquer plugin, até um que o Claudinei não conhece. A regra de "1% de chance"
 * do superpowers faz o modelo carregar skills sem precisar, por isso o uso do modelo só mantém
 * um plugin quando se repete em várias sessões.
 */
export const WINDOW_DAYS = 90
export const KEEP_MODEL_SESSIONS = 3
export const MIN_PROJECT_SESSIONS = 5
/** Nunca sugeridos para desligar: alimentam recursos do próprio Claudinei. */
export const PROTECTED_PLUGINS = ['cc-plugin-you-should-know']

export interface PluginUsage { userUses: number; modelUses: number; modelSessions: number; lastAt: string | null }

/** `globally_off`: instalado e desligado no global — sem histórico, as regras de uso não se aplicam. */
export type RuleVerdict = 'keep' | 'sporadic' | 'disable' | 'little_history' | 'unmeasurable' | 'protected' | 'pending' | 'globally_off'

interface ProjectRef { id: number; name: string; path: string }

const DAY_MS = 86_400_000

/**
 * Uso dos plugins num projeto na janela: só as pastas cujo dono (a pasta mais específica,
 * como na página Uso) é este projeto. `sessions` conta as sessões do Claude com tokens no
 * projeto — os históricos de subagente não são sessões novas.
 */
export function projectPluginUsage(db: Db, project: ProjectRef, all: ProjectRef[], now: Date): { sessions: number; byPlugin: Record<string, PluginUsage> } {
  const since = new Date(now.getTime() - WINDOW_DAYS * DAY_MS).toISOString()
  const owned = new Map<string, boolean>()
  const mine = (cwd: string): boolean => {
    let v = owned.get(cwd)
    if (v === undefined) {
      v = matchProject(cwd, all).some((p) => p.id === project.id)
      owned.set(cwd, v)
    }
    return v
  }

  const sessionRows = db.prepare(`
    SELECT DISTINCT h.file AS file, h.cwd AS cwd FROM usage_index_hourly h
    JOIN usage_index_files f ON f.id = h.file
    WHERE h.engine = 'claude' AND h.hour >= ? AND f.path NOT LIKE '%/subagents/%'
  `).all(since.slice(0, 13)) as Array<{ file: number; cwd: string }>
  const sessions = new Set(sessionRows.filter((r) => mine(r.cwd)).map((r) => r.file)).size

  const rows = db.prepare(`
    SELECT cwd, session, plugin, origin, SUM(uses) AS uses, MAX(last_at) AS last
    FROM usage_index_plugins WHERE day >= ? GROUP BY cwd, session, plugin, origin
  `).all(since.slice(0, 10)) as Array<{ cwd: string; session: string; plugin: string; origin: string; uses: number; last: string }>
  const byPlugin: Record<string, PluginUsage> = {}
  const modelSessions = new Map<string, Set<string>>()
  for (const r of rows) {
    if (!mine(r.cwd)) continue
    const u = (byPlugin[r.plugin] ??= { userUses: 0, modelUses: 0, modelSessions: 0, lastAt: null })
    if (r.origin === 'user') u.userUses += r.uses
    else {
      u.modelUses += r.uses
      let set = modelSessions.get(r.plugin)
      if (!set) modelSessions.set(r.plugin, (set = new Set()))
      set.add(r.session)
    }
    if (!u.lastAt || r.last > u.lastAt) u.lastAt = r.last
  }
  for (const [plugin, set] of modelSessions) byPlugin[plugin].modelSessions = set.size
  return { sessions, byPlugin }
}

/** Sugestão por regra; a ordem dos testes é a ordem de precedência. */
export function classifyPlugin(p: PluginInfo, u: PluginUsage | undefined, projectSessions: number, backfillDone: boolean): RuleVerdict {
  if (p.builtin || PROTECTED_PLUGINS.includes(p.name)) return 'protected'
  if (p.enabledGlobally === false) return 'globally_off'
  if (!backfillDone) return 'pending'
  const measurable = p.skills.length + p.agents.length + p.commands.length + p.mcpServers.length > 0
  if (!measurable) return 'unmeasurable'
  if (u && (u.userUses > 0 || u.modelSessions >= KEEP_MODEL_SESSIONS)) return 'keep'
  if (u && u.modelUses > 0) return 'sporadic'
  return projectSessions >= MIN_PROJECT_SESSIONS ? 'disable' : 'little_history'
}
