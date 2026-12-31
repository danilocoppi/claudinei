import { isExtra } from '../tabs/store.js'
import type { Db } from '../db.js'
import type { SessionManager } from '../claude/manager.js'
import { createProjectsService } from '../projects.js'
import type { Task } from '../tasks.js'

/**
 * O terminal de origem de um pedido a outro agente (tarefa ou pergunta): quem
 * recebe o aviso de resultado e quem mostra o cartão do destino offline.
 */

/** Status em que a sessão está de pé (o mesmo ACTIVE do manager). */
export const ACTIVE: ReadonlySet<string> = new Set(['starting', 'idle', 'working', 'needs_attention'])

export type Terminal = { projectId: number; engine: string; tabId?:string }
export const keyOf = (t: Terminal): string => `${t.projectId}:${t.engine}`+(t.tabId?":"+t.tabId:"")

export function createOrigins(db: Db, manager: Pick<SessionManager, 'list'>) {
  const projects = createProjectsService(db)

  /** Sessões do projeto, da mais recente para a mais antiga (só vivas, se pedido). */
  const latestSessions = (projectId: number, onlyLive: boolean) =>
    manager.list()
      .filter((s) => s.projectId === projectId && !s.extraTab && (!onlyLive || ACTIVE.has(s.status)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

  /**
   * O motor de uma tarefa sem motor de origem: o da sessão viva mais recente do
   * projeto. Com `fallback` (aviso ou cartão que já está pendente e precisa de um
   * lugar para aparecer), sem nenhuma viva vale a sessão mais recente de todas.
   */
  const engineForUnknown = (projectId: number, fallback: boolean): string | null =>
    latestSessions(projectId, true)[0]?.engine ?? (fallback ? latestSessions(projectId, false)[0]?.engine ?? null : null)

  /** O terminal que pediu, ou null se não há quem. */
  const originOf = (t: Pick<Task, 'fromProjectId' | 'fromEngine' | 'fromTabId'>, fallback: boolean): Terminal | null => {
    if (t.fromProjectId == null || !projects.get(t.fromProjectId)) return null
    const engine = t.fromEngine ?? engineForUnknown(t.fromProjectId, fallback)
    const id=t.fromTabId??undefined
    if (id && isExtra(db,id)) {
      if (!engine || !db.prepare("SELECT 1 FROM terminal_tabs WHERE tab_id=? AND project_id=? AND engine=? AND state!='removed'").get(id,t.fromProjectId,engine)) return null
      return {projectId:t.fromProjectId,engine,tabId:id}
    }
    return engine ? { projectId: t.fromProjectId, engine } : null
  }

  return { engineForUnknown, originOf }
}
