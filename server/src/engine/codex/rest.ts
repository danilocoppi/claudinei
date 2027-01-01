import { hasExtra } from '../../tabs/store.js'
import { defaultRows } from '../../tabs/migrate.js'
import type { Db } from '../../db.js'

// Mesmo bloqueio para o botão e o relógio. Não desligar um processo que
// ainda precisa entregar trabalho ou vai receber uma execução em breve.
export function hasPendingCodexWork(db: Db, p: number, tabId?: string,engine='codex'): boolean {
  if (tabId && hasExtra(db,p,engine)) {
    return !!db.prepare(`SELECT 1 FROM operator_queue WHERE tab_id=?
      UNION ALL SELECT 1 FROM tasks WHERE (to_tab_id=? OR from_tab_id=? OR requested_tab_id=?)
        AND (status IN ('queued','in_progress') OR notify='pending')
      UNION ALL SELECT 1 FROM terminal_state_v2 WHERE tab_id=? AND
        (interrupted_at IS NOT NULL OR limit_action='armed' OR goal_status IN ('active','waiting'))
      UNION ALL SELECT 1 FROM schedules WHERE project_id=? AND enabled=1 AND (engine IS NULL OR tab_id=?)
        AND (next_run_at IS NULL OR datetime(next_run_at) <= datetime('now','+5 minutes')) LIMIT 1`)
      .get(tabId,tabId,tabId,tabId,tabId,p,tabId)
  }
  return !!db.prepare(`SELECT 1 FROM operator_queue WHERE project_id=? AND engine=?
          UNION ALL SELECT 1 FROM tasks WHERE (to_project_id=? OR from_project_id=?) AND (status IN ('queued','in_progress') OR notify='pending')
          UNION ALL SELECT 1 FROM ${defaultRows(db, 'terminal_state')} WHERE project_id=? AND engine=? AND
            (interrupted_at IS NOT NULL OR limit_action='armed' OR goal_status IN ('active','waiting'))
          UNION ALL SELECT 1 FROM schedules WHERE project_id=? AND enabled=1 AND (engine IS NULL OR engine=?)
            AND (next_run_at IS NULL OR datetime(next_run_at) <= datetime('now','+5 minutes')) LIMIT 1`).get(p,engine,p,p,p,engine,p,engine)
}
