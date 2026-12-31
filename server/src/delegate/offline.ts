import type { Db } from '../db.js'
import type { SessionManager } from '../claude/manager.js'
import { getEngine, hasEngine } from '../engine/index.js'
import { binAvailableCached } from '../engine/available.js'
import { enginesOf } from '../terminal-engines.js'

/**
 * Offline = nenhuma sessão viva no destino. Codex em repouso conta como
 * sessão viva. Também não pode haver sessão aberta no terminal embutido, que não aparece como ativa no
 * manager mas tem alguém usando.
 */
export function isOffline(db: Db, manager: Pick<SessionManager, 'hasActiveSession'>, projectId: number, engine?: string | null, tabId?:string): boolean {
  return !manager.hasActiveSession(projectId, engine ?? undefined,tabId) && !inTerminal(db, projectId, engine,tabId)
}

export function inTerminal(db: Db, projectId: number, engine?: string | null, tabId?:string): boolean {
  return !!db.prepare(`SELECT 1 FROM sessions WHERE project_id=? AND status='in_terminal' AND (? IS NULL OR engine=?) ${tabId?"AND tab_id=?":""} LIMIT 1`)
    .get(projectId, engine ?? null, engine ?? null,...(tabId?[tabId]:[]))
}

/** `lastUsedAt`: fim do último turno no motor, em UTC do SQLite (`YYYY-MM-DD HH:MM:SS`); null = sem uso registrado. */
export interface EngineUse { id: string; lastUsedAt: string | null }

export const isInstalled = (id: string): boolean => hasEngine(id) && binAvailableCached(getEngine(id).bin())

/**
 * Motores da lista do terminal que estão instalados, na ordem da lista, e o
 * sugerido para acordá-lo: o do turno fechado mais recente. A `updated_at` só
 * decide quando nenhum deles fechou um turno, porque o reinício do serviço a
 * atualiza em terminais que ninguém usou. Sem sessão nenhuma, vale o primeiro
 * da lista, e `used` é falso.
 */
export function engineUses(
  db: Db, projectId: number, installed: (id: string) => boolean = isInstalled,
): { engines: EngineUse[]; suggested: string | null; used: boolean } {
  const rows = db
    .prepare(
      `SELECT engine, MAX(turn_ended_at) AS endedAt, MAX(updated_at) AS updatedAt
         FROM sessions WHERE project_id = ? GROUP BY engine`,
    )
    .all(projectId) as Array<{ engine: string; endedAt: string | null; updatedAt: string }>
  const byEngine = new Map(rows.map((r) => [r.engine, r]))
  const ids = enginesOf(db, projectId).filter(installed)

  /** O motor de data mais recente; no empate, o primeiro da lista. */
  const latest = (dateOf: (id: string) => string | null | undefined): string | null => {
    let best: { id: string; at: string } | null = null
    for (const id of ids) {
      const at = dateOf(id)
      if (at && (!best || at > best.at)) best = { id, at }
    }
    return best?.id ?? null
  }
  const last = latest((id) => byEngine.get(id)?.endedAt) ?? latest((id) => byEngine.get(id)?.updatedAt)

  return {
    engines: ids.map((id) => ({ id, lastUsedAt: byEngine.get(id)?.endedAt ?? null })),
    suggested: last ?? ids[0] ?? null,
    used: last !== null,
  }
}
