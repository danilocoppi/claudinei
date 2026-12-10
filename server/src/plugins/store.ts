import type { Db } from '../db.js'
import type { PluginInfo } from './catalog.js'
import type { PluginUsage, RuleVerdict } from './rules.js'

/** Um plugin na análise: o que ele é, o uso no projeto, a regra e (se pedida) a opinião do agente. */
export interface PluginAnalysisItem {
  plugin: PluginInfo
  usage: PluginUsage | null
  rule: RuleVerdict
  agent?: { verdict: 'keep' | 'disable'; reason: string }
}

export interface PluginAnalysis {
  analyzedAt: string
  projectSessions: number
  backfill: { done: number; total: number }
  items: PluginAnalysisItem[]
  agentAskedAt?: string
  agentTokens?: number
  appliedAt?: string
  applied?: string[] // ids desligados na última aplicação
  appliedEnabled?: string[] // ids desligados no global e ligados neste projeto na última aplicação
  gitignoreWarning?: boolean
}

/**
 * A última análise de plugins de cada projeto (só a mais recente: é ela que o ⋯ mostra).
 * Guardada inteira como JSON; a tabela é criada na primeira vez que a rota sobe.
 */
export function createPluginAnalysisStore(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS plugin_analyses (
    project_id INTEGER PRIMARY KEY, analyzed_at TEXT NOT NULL, data TEXT NOT NULL)`)
  const get = db.prepare('SELECT data FROM plugin_analyses WHERE project_id = ?')
  const put = db.prepare(`INSERT INTO plugin_analyses (project_id, analyzed_at, data) VALUES (?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET analyzed_at = excluded.analyzed_at, data = excluded.data`)
  return {
    get(projectId: number): PluginAnalysis | null {
      const r = get.get(projectId) as { data: string } | undefined
      if (!r) return null
      try { return JSON.parse(r.data) as PluginAnalysis } catch { return null }
    },
    save(projectId: number, a: PluginAnalysis): void {
      put.run(projectId, a.analyzedAt, JSON.stringify(a))
    },
  }
}

export type PluginAnalysisStore = ReturnType<typeof createPluginAnalysisStore>
