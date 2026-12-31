import { migrated, resolveDefault } from './tabs/store.js'
import type { Db } from './db.js'
import { CANCELLED_TEXT } from './delegate/chain.js'

export type TaskStatus = 'queued' | 'in_progress' | 'completed' | 'failed'

/** `question`: pergunta (ask_agent) guardada para um terminal offline; a resposta é o texto final do turno. */
export type TaskKind = 'task' | 'question'

/**
 * Estado do aviso de resultado ao terminal que delegou: `pending` (esperando a
 * entrega), `delivered` (entregue numa mensagem do Claudinei), `dismissed` (o
 * operador fechou o aviso; o resultado segue em list_tasks), `none` (não há quem
 * acordar). A coluna fica NULL nas tarefas antigas e nas que ainda não terminaram.
 */
export type TaskNotify = 'pending' | 'delivered' | 'dismissed' | 'none'

export interface Task {
  spentTokens?: number | null
  id: number
  fromTabId?: string | null
  requestedTabId?: string | null
  toTabId?: string | null
  fromProjectId: number | null
  fromProjectName: string | null
  toProjectId: number
  toProjectName: string
  /** Engine que despachou (null: operador/desconhecida) e engine que executou (null: ainda não entregue). */
  fromEngine: string | null
  toEngine: string | null
  /** Destino explícito, inclusive antes da entrega e ao voltar para a fila. */
  requestedEngine: string | null
  description: string
  status: TaskStatus
  result: string | null
  notify: TaskNotify | null
  /** Cadeia de delegação (null nas tarefas de antes dos freios): a mãe, a raiz e a profundidade (raiz = 0). */
  parentTaskId: number | null
  rootTaskId: number | null
  depth: number | null
  kind: TaskKind
  /** 1 = o operador escolheu "deixar na fila": segue entregável, só não tem cartão. */
  parked: 0 | 1
  /** Por que a última tentativa de acordar o destino falhou. */
  wakeError: string | null
  /** Nível da pergunta na cadeia de perguntas (null nas tarefas). */
  askLevel: number | null
  createdAt: string
  updatedAt: string
}

/** Colunas da Task com os nomes dos projetos; cada consulta acrescenta o WHERE/ORDER. */
const selectTask = (tabs:boolean) => `SELECT t.id as id,
       ${tabs ? "t.from_tab_id AS fromTabId,t.requested_tab_id AS requestedTabId,t.to_tab_id AS toTabId," : ""}
       t.from_project_id as fromProjectId, fp.name as fromProjectName,
       t.to_project_id as toProjectId, tp.name as toProjectName,
       t.from_engine as fromEngine, t.to_engine as toEngine, t.requested_engine as requestedEngine,
       t.description as description, t.status as status, t.result as result,
       t.notify as notify, t.spent_tokens as spentTokens,
       t.parent_task_id as parentTaskId, t.root_task_id as rootTaskId, t.depth as depth,
       t.kind as kind, t.parked as parked, t.wake_error as wakeError, t.ask_level as askLevel,
       t.created_at as createdAt, t.updated_at as updatedAt
  FROM tasks t
  LEFT JOIN projects fp ON fp.id = t.from_project_id
  JOIN projects tp ON tp.id = t.to_project_id`

// O mesmo UPDATE fecha a tarefa e reserva o aviso, antes de qualquer gancho
// em memória. Não inferir avisos de linhas históricas com notify nulo.
const notifyOnFinish = "CASE WHEN from_project_id IS NULL THEN 'none' ELSE 'pending' END"

export function createTasksService(db: Db) {
  const tabs = migrated(db)
  const SELECT_TASK = selectTask(tabs)
  const scope = (project:number,engine:string|null,id?:string) => {
    const tab = id ?? (engine && resolveDefault(db,project,engine))
    return tabs && tab ? [tab] : []
  }
  return {
    /**
     * Sem `chain`, a tarefa abre uma cadeia: sem mãe, raiz = o próprio id (gravado
     * logo após o insert, pois o id só existe depois) e profundidade 0.
     */
    create(
      fromProjectId: number | null, toProjectId: number, description: string, status: TaskStatus = 'queued', fromEngine: string | null = null,
      chain?: { parentTaskId: number | null; rootTaskId: number | null; depth: number },
      opts?: { fromTabId?:string; requestedTabId?:string; kind?: TaskKind; askLevel?: number; requestedEngine?: string },
    ): { id: number } {
      const info = db
        .prepare(`INSERT INTO tasks (from_project_id, to_project_id, description, status, from_engine, parent_task_id, root_task_id, depth, kind, ask_level, requested_engine${tabs?',from_tab_id,requested_tab_id':''}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${tabs?',?,?':''})`)
        .run(fromProjectId, toProjectId, description, status, fromEngine, chain?.parentTaskId ?? null, chain?.rootTaskId ?? null, chain?.depth ?? 0,
          opts?.kind ?? 'task', opts?.askLevel ?? null, opts?.requestedEngine ?? null,...(tabs?[opts?.fromTabId??null,opts?.requestedTabId??null]:[]))
      const id = Number(info.lastInsertRowid)
      if (chain?.rootTaskId == null) db.prepare(`UPDATE tasks SET root_task_id=? WHERE id=?`).run(id, id)
      return { id }
    },

    /** Quantas tarefas a cadeia já criou (a raiz inclusive). */
    countInRoot(rootTaskId: number): number {
      return (db.prepare(`SELECT COUNT(*) as n FROM tasks WHERE root_task_id = ?`).get(rootTaskId) as { n: number }).n
    },

    /**
     * Sobe pela cadeia a partir de `taskId` (inclusive) e devolve quem despachou
     * cada tarefa ainda em andamento: são os projetos que esperam por esta cadeia.
     */
    openAncestorOrigins(taskId: number, targetTabId?:string): number[] {
      const rows = db
        .prepare(
          `WITH RECURSIVE up(id, parent, origin, status, tab) AS (
             SELECT id, parent_task_id, from_project_id, status, ${tabs?'from_tab_id':'NULL'} FROM tasks WHERE id = ?
             UNION ALL
             SELECT t.id, t.parent_task_id, t.from_project_id, t.status, ${tabs?'t.from_tab_id':'NULL'} FROM tasks t JOIN up ON t.id = up.parent
           )
           SELECT origin FROM up WHERE status = 'in_progress' AND origin IS NOT NULL AND (tab IS NULL OR ? IS NULL OR tab=?)`,
        )
        .all(taskId,targetTabId??null,targetTabId??null) as Array<{ origin: number }>
      return rows.map((r) => r.origin)
    },

    /**
     * Desfechos mais recentes do que este terminal mandou a este projeto, da mais nova para a mais antiga.
     * Quem chama deve passar um `limit` folgado (~20): as falhas que não contam para o corte
     * só são puladas depois da busca, e um limite curto as deixaria ocupar a janela toda.
     */
    recentOutcomes(fromProjectId: number, fromEngine: string | null, toProjectId: number, limit: number): Array<{ status: TaskStatus; result: string | null; updatedAt: string }> {
      return db
        .prepare(
          `SELECT status, result, updated_at as updatedAt FROM tasks
           WHERE from_project_id = ? AND from_engine IS ? AND to_project_id = ? AND status IN ('completed', 'failed')
           ORDER BY updated_at DESC, id DESC LIMIT ?`,
        )
        .all(fromProjectId, fromEngine, toProjectId, limit) as Array<{ status: TaskStatus; result: string | null; updatedAt: string }>
    },

    /** Registra a engine que de fato recebeu a task (conhecida só na entrega do drain). */
    setToEngine(id: number, engine: string, tabId?:string): void {
      if (tabs && tabId) db.prepare('UPDATE tasks SET to_engine=?,to_tab_id=? WHERE id=?').run(engine,tabId,id)
      else db.prepare(`UPDATE tasks SET to_engine=?, updated_at=datetime('now') WHERE id=?`).run(engine, id)
    },

    /** Promove a queued mais antiga do projeto alvo para in_progress (entrega da fila). O motivo da última falha ao acordar sai. */
    markInProgress(id: number, engine?:string,tabId?:string): boolean {
      if (engine) {
        // Revalida a escolha na própria reivindicação, antes do envio ao processo.
        const match = tabs ? `AND (requested_tab_id = ? OR (requested_tab_id IS NULL AND
          EXISTS (SELECT 1 FROM terminal_tabs WHERE tab_id=? AND is_default=1)))` : ''
        return db.prepare(`UPDATE tasks SET status='in_progress', started_at=datetime('now'), wake_error=NULL,
          updated_at=datetime('now'), to_engine=?${tabs ? ',to_tab_id=?' : ''}
          WHERE id=? AND status='queued' AND (requested_engine IS NULL OR requested_engine=?) ${match}`)
          .run(engine, ...(tabs ? [tabId ?? null] : []), id, engine, ...(tabs ? [tabId ?? null, tabId ?? null] : [])).changes === 1
      }
      return db.prepare(
        `UPDATE tasks SET status='in_progress', started_at=datetime('now'), wake_error=NULL, updated_at=datetime('now') WHERE id=? AND status='queued'`,
      ).run(id).changes===1
    },

    /** FIFO entre pedidos compatíveis. O motor ocupado não bloqueia o restante da fila. */
    nextQueued(toProjectId: number, engines?: string[]): Task | undefined {
      if (engines?.length === 0) return
      const compatible = engines ? `AND (t.requested_engine IS NULL OR t.requested_engine IN (${engines.map(() => '?').join(',')}))` : ''
      return db
        .prepare(
          `${SELECT_TASK}
           WHERE t.to_project_id = ? AND t.status = 'queued' ${compatible}
           ORDER BY t.id ASC
           LIMIT 1`,
        )
        .get(toProjectId, ...(engines ?? [])) as Task | undefined
    },

    /** Pedidos na fila que podem ter cartão: com projeto de origem e sem a marca de "deixar na fila". */
    queuedWithOrigin(): Task[] {
      return db
        .prepare(
          `${SELECT_TASK}
           WHERE t.status = 'queued' AND t.parked = 0 AND t.from_project_id IS NOT NULL
           ORDER BY t.id ASC`,
        )
        .all() as Task[]
    },

    /** Tudo o que espera pelo projeto alvo, marcadas e sem origem inclusive, da mais antiga para a mais nova. */
    nextForTabs(projectId:number, free:{tabId?:string|null; engine:string; extra:boolean}[]) {
      if (!free.length) return
      if (!tabs) return this.nextQueued(projectId,free.map(s=>s.engine))
      // Pedidos antigos sem motor continuam elegíveis apenas para as padrões.
      const ids=free.map(s=>s.tabId).filter(Boolean)
      const engines=free.filter(s=>!s.extra).map(s=>s.engine)
      return db.prepare(`${SELECT_TASK} WHERE t.to_project_id=? AND t.status='queued' AND (
        t.requested_tab_id IN (SELECT value FROM json_each(?)) OR
        (t.requested_tab_id IS NULL AND ? AND (t.requested_engine IS NULL OR t.requested_engine IN (SELECT value FROM json_each(?)))))
        ORDER BY t.id LIMIT 1`).get(projectId,JSON.stringify(ids),engines.length,JSON.stringify(engines)) as Task|undefined
    },

    queuedTo(toProjectId: number): Task[] {
      return db
        .prepare(
          `${SELECT_TASK}
           WHERE t.to_project_id = ? AND t.status = 'queued'
           ORDER BY t.id ASC`,
        )
        .all(toProjectId) as Task[]
    },

    /** "Deixar na fila": o pedido espera sem cartão até o destino subir por qualquer motivo. */
    park(ids: number[]): void {
      const stmt = db.prepare(`UPDATE tasks SET parked=1 WHERE id=?`)
      db.transaction(() => { for (const id of ids) stmt.run(id) })()
    },

    /** Grava (ou limpa, com null) o motivo da falha ao acordar o destino. */
    setWakeError(ids: number[], error: string | null): void {
      const stmt = db.prepare(`UPDATE tasks SET wake_error=? WHERE id=?`)
      db.transaction(() => { for (const id of ids) stmt.run(error, id) })()
    },

    /** O destino respondeu: o motivo da falha de antes sai de tudo o que ainda espera por ele. */
    clearWakeErrors(toProjectId: number, engine?: string, tabId?: string): void {
      const filter = !tabs ? '' : tabId ? 'AND requested_tab_id=?'
        : 'AND (requested_tab_id IS NULL OR requested_tab_id IN (SELECT tab_id FROM terminal_tabs WHERE is_default=1))'
      db.prepare(`UPDATE tasks SET wake_error=NULL WHERE to_project_id=? AND status='queued' AND wake_error IS NOT NULL
        AND (? IS NULL OR requested_engine IS NULL OR requested_engine=?) ${filter}`).run(toProjectId, engine ?? null, engine ?? null,...(tabs && tabId?[tabId]:[]))
    },

    /**
     * Devolve à fila a entregue cujo destino morreu antes de responder: volta a
     * não ter executora nem início, e o cartão reaparece com o motivo. O uso da
     * tentativa que morreu sai também: ele só é gravado enquanto está vazio, e
     * barraria o da entrega de verdade. Só vale para a que está em andamento;
     * `false` = nada mudou.
     */
    requeue(id: number, reason: string | null): boolean {
      return db
        .prepare(
          `UPDATE tasks SET status='queued', to_engine=NULL, started_at=NULL, usage_json=NULL, parked=0, wake_error=?, updated_at=datetime('now')
           WHERE id=? AND status='in_progress'`,
        )
        .run(reason, id).changes > 0
    },

    /** Cancelamento do operador: só fecha a que ainda está na fila (`false` = já foi entregue ou encerrada). */
    cancelQueued(id: number): boolean {
      return db
        .prepare(`UPDATE tasks SET status='failed', result=?, notify=${notifyOnFinish}, updated_at=datetime('now') WHERE id=? AND status='queued'`)
        .run(CANCELLED_TEXT, id).changes > 0
    },

    /**
     * O projeto vai ser excluído: as perguntas dele que esperam na fila fecham
     * como canceladas, porque a resposta não teria a quem chegar (e por isso não
     * há aviso). As tarefas ficam: valem sem quem as pediu. Devolve o que fechou.
     */
    cancelQuestionsFrom(fromProjectId: number): number[] {
      const rows = db
        .prepare(
          `UPDATE tasks SET status='failed', result=?, notify='none', updated_at=datetime('now')
           WHERE from_project_id=? AND kind='question' AND status='queued' RETURNING id`,
        )
        .all(CANCELLED_TEXT, fromProjectId) as { id: number }[]
      return rows.map((r) => r.id)
    },

    spentInRoot(id: number): number {
      return (db.prepare('SELECT COALESCE(SUM(spent_tokens),0) AS n FROM tasks WHERE root_task_id=?').get(id) as { n: number }).n
    },
    setResult(id: number, status: 'completed' | 'failed', result: string, spent?: number): void {
      db.prepare(
        `UPDATE tasks SET status=?, result=?, spent_tokens=?, notify=${notifyOnFinish}, updated_at=datetime('now')
           WHERE id=? AND status IN ('queued','in_progress')`,
      ).run(status, result, spent ?? null, id)
    },

    /** Grava o estado do aviso de resultado de várias tarefas de uma vez. */
    setNotify(ids: number[], notify: TaskNotify): void {
      if (ids.length === 0) return
      const stmt = db.prepare(`UPDATE tasks SET notify=? WHERE id=?`)
      db.transaction(() => { for (const id of ids) stmt.run(notify, id) })()
    },

    /**
     * Avisos pendentes do terminal de origem (projeto + motor), da mais antiga
     * para a mais nova. `fromEngine` nulo casa só as tarefas sem motor de origem.
     */
    pendingNotifyFor(fromProjectId: number, fromEngine: string | null,tabId?:string): Task[] {
      const args=scope(fromProjectId,fromEngine,tabId)
      return db
        .prepare(
          `${SELECT_TASK}
           WHERE t.from_project_id = ? AND t.from_engine IS ? AND t.notify = 'pending' ${args.length?'AND t.from_tab_id=?':''}
           ORDER BY t.id ASC`,
        )
        .all(fromProjectId, fromEngine,...args) as Task[]
    },

    /** Todos os avisos pendentes, da mais antiga para a mais nova (subida do serviço). */
    allPendingNotify(): Task[] {
      return db
        .prepare(
          `${SELECT_TASK}
           WHERE t.notify = 'pending'
           ORDER BY t.id ASC`,
        )
        .all() as Task[]
    },

    /** Quantas tarefas desta origem (projeto + motor) seguem na fila ou em andamento. */
    openFrom(fromProjectId: number, fromEngine: string,tabId?:string): number {
      const args=scope(fromProjectId,fromEngine,tabId)
      const row = db
        .prepare(
          `SELECT COUNT(*) as n FROM tasks
           WHERE from_project_id = ? AND from_engine = ? ${args.length?'AND from_tab_id=?':''} AND status IN ('queued', 'in_progress')`,
        )
        .get(fromProjectId, fromEngine,...args) as { n: number }
      return row.n
    },

    list(limit = 100): Task[] {
      const rows = db
        .prepare(
          `${SELECT_TASK}
           ORDER BY t.id DESC
           LIMIT ?`,
        )
        .all(limit) as Task[]
      return rows
    },

    get(id: number): Task | undefined {
      return db
        .prepare(
          `${SELECT_TASK}
           WHERE t.id = ?`,
        )
        .get(id) as Task | undefined
    },

    /**
     * Tarefas em andamento entregues a este terminal (projeto + motor), da mais
     * antiga para a mais nova. Na subida, são as que o reinício deixou presas ao
     * turno interrompido: religadas se o terminal retoma, fechadas se não.
     */
    inProgressFor(toProjectId: number, toEngine: string, tabId?:string): Task[] {
      const args=scope(toProjectId,toEngine,tabId)
      return db
        .prepare(
          `${SELECT_TASK}
           WHERE t.to_project_id = ? AND t.to_engine = ? ${args.length?'AND t.to_tab_id=?':''} AND t.status = 'in_progress'
           ORDER BY t.id ASC`,
        )
        .all(toProjectId, toEngine,...args) as Task[]
    },

    /** Todas as tarefas em andamento, da mais antiga para a mais nova (varredura da subida). */
    listInProgress(): Task[] {
      return db
        .prepare(
          `${SELECT_TASK}
           WHERE t.status = 'in_progress'
           ORDER BY t.id ASC`,
        )
        .all() as Task[]
    },
  }
}

export type TasksService = ReturnType<typeof createTasksService>
