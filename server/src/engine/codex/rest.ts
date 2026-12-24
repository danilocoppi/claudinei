import type { Db } from '../../db.js'

// Mesmo bloqueio para o botão e o relógio. Não desligar um processo que
// ainda precisa entregar trabalho ou vai receber uma execução em breve.
export function hasPendingCodexWork(db: Db, p: number): boolean {
  return !!db.prepare(`SELECT 1 FROM operator_queue WHERE project_id=? AND engine='codex'
          UNION ALL SELECT 1 FROM tasks WHERE (to_project_id=? OR from_project_id=?) AND (status IN ('queued','in_progress') OR notify='pending')
          UNION ALL SELECT 1 FROM terminal_state WHERE project_id=? AND engine='codex' AND
            (interrupted_at IS NOT NULL OR limit_action='armed' OR goal_status IN ('active','waiting'))
          UNION ALL SELECT 1 FROM schedules WHERE project_id=? AND enabled=1 AND (engine IS NULL OR engine='codex')
            AND (next_run_at IS NULL OR datetime(next_run_at) <= datetime('now','+5 minutes')) LIMIT 1`).get(p,p,p,p,p)
}
