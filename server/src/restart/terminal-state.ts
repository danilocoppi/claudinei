import { resolveDefault, migrated, isExtra, extraOfSession } from '../tabs/store.js'
import { defaultRows } from '../tabs/migrate.js'
import { randomUUID } from 'node:crypto'
import type { Db } from '../db.js'
import type { Question } from '../claude/session.js'
import { GOAL_MAX_TURNS } from '../goal/texts.js'
import { SCHEDULE_RUN_TEXTS } from '../../../shared/schedule-run.js'

/**
 * Estado de reinício por terminal (projeto + motor): os interruptores
 * ("Iniciar com o Claudinei", "Retomar trabalho interrompido" e "Continuar
 * sozinho quando o limite reabrir"), a marca de turno interrompido pelo
 * reinício do serviço e o limite de uso que o terminal bateu.
 *
 * Terminal sem linha é o padrão: tudo desligado e nada interrompido. As linhas
 * só nascem quando algo é gravado.
 */

/**
 * Por que uma interrupção não foi retomada sozinha:
 * - `off`: "retomar" desligado no terminal;
 * - `question`: havia pergunta aberta, e o agente seguiria sem a decisão;
 * - `limit`: já foi retomada 3 vezes seguidas sem concluir;
 * - `failed`: a retomada automática falhou.
 * - `uncertain`: o serviço caiu antes do resultado da retomada.
 */
export type HoldReason = 'off' | 'question' | 'limit' | 'failed' | 'uncertain'

/**
 * O que fazer quando o limite de uso reabrir:
 * - `none`: nada, só o aviso;
 * - `armed`: retomar sozinho (com a folga depois do `resetsAt`);
 * - `snoozed`: esconder o aviso até a reabertura, sem mandar nada.
 */
export type LimitAction = 'none' | 'armed' | 'snoozed'

/** Quem disparou o turno que bateu o limite. */
export type LimitOrigin = 'operator' | 'schedule' | 'task' | 'claudinei'

/**
 * Estado do goal (`/goal`) do terminal:
 * - `active`: o laço segue (o "continue" sai no fim de cada turno);
 * - `waiting`: esperando tarefas que o próprio terminal delegou;
 * - `paused`: parado por um motivo (`GoalPause`), sem mensagem;
 * - `cap`: chegou ao teto de turnos sem `goal_done`;
 * - `done`: o agente declarou cumprido (`goal_done`), com a evidência.
 */
export type GoalStatus = 'active' | 'waiting' | 'paused' | 'cap' | 'done'

/** Por que o goal pausou: mensagem do operador, turno com erro, limite de uso ou Esc. */
export type GoalPause = 'operator' | 'error' | 'limit' | 'interrupt'

const GOAL_STATUSES: readonly string[] = ['active', 'waiting', 'paused', 'cap', 'done'] satisfies GoalStatus[]
const GOAL_PAUSES: readonly string[] = ['operator', 'error', 'limit', 'interrupt'] satisfies GoalPause[]

const LIMIT_ACTIONS: readonly string[] = ['none', 'armed', 'snoozed'] satisfies LimitAction[]
const LIMIT_ORIGINS: readonly string[] = ['operator', 'schedule', 'task', 'claudinei'] satisfies LimitOrigin[]

export interface TerminalStateRow {
  tabId?: string
  projectId: number; engine: string
  autostart: boolean; autoResume: boolean
  interruptedAt: string | null; interruptedLocalId: string | null
  lostQuestion: Question[] | null; resumeCount: number
  holdReason: HoldReason | null   // null + interruptedAt = na fila para retomar
  autoResumeLimit: boolean
  limitHitAt: string | null       // null = sem limite ativo
  limitResetsAt: number | null    // epoch SEGUNDOS; null = reabertura desconhecida
  limitAction: LimitAction; limitOrigin: LimitOrigin | null
  limitTries: number              // retomadas automáticas na janela; zera num turno sem erro
  goalCriterion: string | null    // null = sem goal
  goalStatus: GoalStatus | null
  goalPause: GoalPause | null     // só com goalStatus = 'paused'
  goalTurns: number               // turnos do goal contados até aqui
  goalEvidence: string | null     // a evidência do goal_done
  goalStartedAt: string | null
}

/** Pedidos deste terminal a outro que está offline: a pergunta "posso acordar?" (delegate/wake-offline.ts). */
export interface WakeCard {
  restricted?: true
  revision?: string
  /** O terminal de destino, o que está offline. */
  projectId?: number
  projectName?: string
  requestedEngine?: string
  requestedTabId?: string
  /** Motor escolhido, ou o da origem quando disponível, ou o último usado. */
  suggested: string | null
  /**
   * `blocked`: aviso aberto no motor, que seguraria o pedido. O resto é o que mais
   * sai ao subir com ele: `operatorMessages`, da fila do operador; `taskResults`,
   * das tarefas que o terminal delegou; `goal`, a continuação do `/goal`.
   */
  engines: {
    id: string; lastUsedAt: string | null; blocked: 'interrupted' | 'usage_limit' | null
    operatorMessages: number; taskResults: number; goal: boolean; otherRequests?: number
  }[]
  requests: { id: number; kind: 'task' | 'question'; excerpt: string }[]
  /** Os demais pedidos na fila do destino, fora deste cartão. */
  otherRequests: number
  /** Por que a última tentativa de acordar falhou. */
  error: string | null
}

export interface TerminalStateDto {
  tabId?: string
  projectId: number; engine: string; autostart: boolean; autoResume: boolean
  interruption: null | { at: string; reason: HoldReason | 'queued'; question?: Question[] }
  autoResumeLimit: boolean
  usageLimit: null | { hitAt: string; resetsAt: number | null; action: LimitAction; origin: LimitOrigin }
  /**
   * Resultados de tarefas delegadas por este terminal esperando a entrega (só os
   * pendentes). Vem do serviço do aviso de tarefa, pelo `decorate` do reinício;
   * o `toDto` sozinho dá a lista vazia.
   */
  taskResults: ({ id: number; restricted: true } | { id: number; restricted?: false; toProjectName: string; status: 'completed' | 'failed' })[]
  /**
   * Os resultados pendentes estão segurados pela marca do limite de uso (o lugar
   * 4 do árbitro): o limite está ativo, ou já saiu e o terminal ainda não voltou
   * a trabalhar. A tela usa para mostrar o aviso com a sessão viva parada. Vem do
   * `decorate` do aviso de tarefa; o `toDto` sozinho dá false.
   */
  taskResultsHeld: boolean
  /**
   * Um cartão por terminal offline a que este mandou pedidos. Vem do serviço de
   * acordar, pelo `decorate`; o `toDto` sozinho dá a lista vazia.
   */
  wakeRequests: WakeCard[]
  /** O goal do terminal (`/goal`), do próprio estado gravado; null = sem goal. */
  goal: null | { criterion: string; status: GoalStatus; pause: GoalPause | null; turns: number; max: typeof GOAL_MAX_TURNS; evidence: string | null }
}

/** Erro com que fecham a tarefa encaminhada e a execução de agendamento que o reinício matou. */
export const RESTART_FAIL_TEXT = SCHEDULE_RUN_TEXTS.restart

interface RawRow {
  project_id: number; engine: string
  autostart: number; auto_resume: number
  interrupted_at: string | null; interrupted_local_id: string | null; lost_question: string | null
  resume_count: number; hold_reason: string | null
  auto_resume_limit: number
  limit_hit_at: string | null; limit_resets_at: number | null
  limit_action: string; limit_origin: string | null; limit_tries: number
  goal_criterion: string | null; goal_status: string | null; goal_pause_reason: string | null
  goal_turns: number; goal_evidence: string | null; goal_started_at: string | null
}

/** JSON das perguntas gravado no banco. Ilegível vira `null`: perder o texto da pergunta não pode derrubar a subida. */
function parseQuestions(raw: string | null): Question[] | null {
  if (raw == null) return null
  try {
    const v = JSON.parse(raw) as unknown
    return Array.isArray(v) ? (v as Question[]) : null
  } catch {
    return null
  }
}

function fromRaw(r: RawRow): TerminalStateRow {
  return {
    projectId: r.project_id,
    engine: r.engine,
    autostart: r.autostart === 1,
    autoResume: r.auto_resume === 1,
    interruptedAt: r.interrupted_at,
    interruptedLocalId: r.interrupted_local_id,
    lostQuestion: parseQuestions(r.lost_question),
    resumeCount: r.resume_count,
    holdReason: r.hold_reason as HoldReason | null,
    autoResumeLimit: r.auto_resume_limit === 1,
    limitHitAt: r.limit_hit_at,
    limitResetsAt: r.limit_resets_at,
    // Valor desconhecido no banco não arma nem adia nada: vira 'none'.
    limitAction: LIMIT_ACTIONS.includes(r.limit_action) ? (r.limit_action as LimitAction) : 'none',
    limitOrigin: r.limit_origin != null && LIMIT_ORIGINS.includes(r.limit_origin) ? (r.limit_origin as LimitOrigin) : null,
    limitTries: r.limit_tries,
    goalCriterion: r.goal_criterion,
    // Estado desconhecido no banco não gira o laço: vira sem goal.
    goalStatus: r.goal_status != null && GOAL_STATUSES.includes(r.goal_status) ? (r.goal_status as GoalStatus) : null,
    goalPause: r.goal_pause_reason != null && GOAL_PAUSES.includes(r.goal_pause_reason) ? (r.goal_pause_reason as GoalPause) : null,
    goalTurns: r.goal_turns,
    goalEvidence: r.goal_evidence,
    goalStartedAt: r.goal_started_at,
  }
}

function defaultRow(projectId: number, engine: string): TerminalStateRow {
  return {
    projectId, engine,
    autostart: false, autoResume: false,
    interruptedAt: null, interruptedLocalId: null,
    lostQuestion: null, resumeCount: 0, holdReason: null,
    autoResumeLimit: false,
    limitHitAt: null, limitResetsAt: null, limitAction: 'none', limitOrigin: null, limitTries: 0,
    goalCriterion: null, goalStatus: null, goalPause: null, goalTurns: 0, goalEvidence: null, goalStartedAt: null,
  }
}

/** Grava a interrupção sem tocar nos interruptores nem no contador; zera o motivo de espera. */
function markInterruptedSql(db: Db, projectId: number, engine: string, localId: string, question: Question[] | null): void {
  const extra = extraOfSession(db,localId)
  db.prepare(
    `INSERT INTO ${extra ? 'terminal_state_v2 (tab_id,' : 'terminal_state ('}project_id, engine, interrupted_at, interrupted_local_id, lost_question, hold_reason)
     VALUES (${extra ? '?,' : ''}?, ?, datetime('now'), ?, ?, NULL)
     ON CONFLICT(${extra ? 'tab_id' : 'project_id, engine'}) DO UPDATE SET
       interrupted_at = datetime('now'),
       interrupted_local_id = excluded.interrupted_local_id,
       lost_question = excluded.lost_question,
       hold_reason = NULL, resume_pending = NULL,
       resume_stage = CASE WHEN resume_pending IS NOT NULL THEN 'interrupted' ELSE resume_stage END`,
  ).run(...(extra ? [extra] : []), projectId, engine, localId, question ? JSON.stringify(question) : null)
}

// Até os demais consumidores de projeto + motor conhecerem abas, o
// resultado da extra só pode liquidar a entrega da própria execução.
export function settleExtra(db: Db, tabId: string, localId: string, stage: 'operator' | 'result', closing: boolean) {
  const clear = stage === 'operator' || closing
  db.prepare(`UPDATE terminal_state_v2 SET resume_count=0,
    resume_stage=CASE WHEN resume_pending IS NOT NULL THEN ? ELSE resume_stage END,
    resume_pending=NULL
    ${clear ? ', interrupted_at=NULL,interrupted_local_id=NULL,hold_reason=NULL,lost_question=NULL' : ''}
    WHERE tab_id=? AND (resume_pending IS NULL OR resume_pending=?)`).run(stage,tabId,localId)
}

export function createTerminalStateStore(db: Db, goalTabId?:string) {
  const selectOne = db.prepare(`SELECT * FROM ${defaultRows(db, 'terminal_state')} WHERE project_id = ? AND engine = ?`)
  const selectAll = db.prepare(`SELECT * FROM ${defaultRows(db, 'terminal_state')} ORDER BY project_id, engine`)
  const clearSql = db.prepare(
    `UPDATE terminal_state
        SET interrupted_at = NULL, interrupted_local_id = NULL, lost_question = NULL, hold_reason = NULL
      WHERE project_id = ? AND engine = ?`,
  )
  // Não mexe em `limit_tries`: a tentativa automática conta por janela, e só um
  // turno sem erro a zera (resetLimitTries).
  // Só a padrão escreve na tabela compatível. A extra nunca passa pelos
  // gatilhos de sincronização da versão anterior.
  function updateState(projectId: number, engine: string, tabId: string | undefined,
    set: string, values: (number | string | null)[] = [], create = false) {
    const extra = isExtra(db,tabId)
    const table = extra ? 'terminal_state_v2' : 'terminal_state'
    if (create) {
      db.prepare(`INSERT INTO ${table}(project_id,engine${extra?',tab_id':''})
        VALUES(?,?${extra?',?':''}) ON CONFLICT DO NOTHING`)
        .run(projectId,engine,...(extra?[tabId!]:[]))
    }
    db.prepare(`UPDATE ${table} SET ${set} WHERE project_id=? AND engine=?${extra?' AND tab_id=?':''}`)
      .run(...values,projectId,engine,...(extra?[tabId!]:[]))
  }
  const clearLimit = (p:number,e:string,tabId?:string) => updateState(p,e,tabId,
    "limit_hit_at=NULL, limit_resets_at=NULL, limit_action='none', limit_origin=NULL")
  const selectByAction = db.prepare(
    `SELECT * FROM ${defaultRows(db, 'terminal_state')}
      WHERE limit_action = ? AND limit_hit_at IS NOT NULL ORDER BY project_id, engine`,
  )

  function get(projectId: number, engine: string, tabId = goalTabId): TerminalStateRow {
    if (isExtra(db,tabId)) {
      const row = db.prepare('SELECT * FROM terminal_state_v2 WHERE project_id=? AND engine=? AND tab_id=?')
        .get(projectId,engine,tabId) as RawRow | undefined
      return row ? fromRaw(row) : defaultRow(projectId,engine)
    }
    const r = selectOne.get(projectId, engine) as RawRow | undefined
    return r ? fromRaw(r) : defaultRow(projectId, engine)
  }

  return {
    get,

    defaultTabId: (p:number,e:string) => resolveDefault(db,p,e),
    extras() {
      if (!migrated(db)) return []
      const rows = db.prepare(`SELECT s.* FROM terminal_state_v2 s JOIN terminal_tabs t USING(tab_id)
        WHERE t.is_default=0 AND t.state!='removed' ORDER BY s.project_id,s.engine,t.sort_order`).all()
      return (rows as (RawRow & {tab_id:string})[]).map(r => ({...fromRaw(r),tabId:r.tab_id}))
    },

    list(): TerminalStateRow[] {
      return (selectAll.all() as RawRow[]).map(fromRaw)
    },

    /** Grava só os interruptores que vieram; o que ficou de fora mantém o valor. */
    setPrefs(
      projectId: number, engine: string,
      p: { autostart?: boolean; autoResume?: boolean; autoResumeLimit?: boolean }, tabId?: string,
    ): TerminalStateRow {
      const bit = (v: boolean | undefined) => (v === undefined ? null : v ? 1 : 0)
      const autostart = bit(p.autostart)
      const autoResume = bit(p.autoResume)
      const autoResumeLimit = bit(p.autoResumeLimit)
      if (isExtra(db,tabId)) {
        db.prepare(`INSERT INTO terminal_state_v2(tab_id,project_id,engine,autostart,auto_resume,auto_resume_limit)
          VALUES(?,?,?,coalesce(?,0),coalesce(?,0),coalesce(?,0))
          ON CONFLICT(tab_id) DO UPDATE SET autostart=coalesce(?,autostart),auto_resume=coalesce(?,auto_resume),
            auto_resume_limit=coalesce(?,auto_resume_limit)`)
          .run(tabId,projectId,engine,autostart,autoResume,autoResumeLimit,autostart,autoResume,autoResumeLimit)
        return get(projectId,engine,tabId)
      }
      db.prepare(
        `INSERT INTO terminal_state (project_id, engine, autostart, auto_resume, auto_resume_limit)
         VALUES (?, ?, COALESCE(?, 0), COALESCE(?, 0), COALESCE(?, 0))
         ON CONFLICT(project_id, engine) DO UPDATE SET
           autostart = COALESCE(?, autostart),
           auto_resume = COALESCE(?, auto_resume),
           auto_resume_limit = COALESCE(?, auto_resume_limit)`,
      ).run(projectId, engine, autostart, autoResume, autoResumeLimit, autostart, autoResume, autoResumeLimit)
      return get(projectId, engine)
    },

    markInterrupted(projectId: number, engine: string, localId: string, question: Question[] | null): void {
      markInterruptedSql(db, projectId, engine, localId, question)
    },

    setHold(projectId: number, engine: string, reason: HoldReason, tabId?: string): void {
      if (isExtra(db,tabId)) {
        db.prepare('UPDATE terminal_state_v2 SET hold_reason=? WHERE tab_id=?').run(reason,tabId)
        return
      }
      db.prepare(
        `INSERT INTO terminal_state (project_id, engine, hold_reason) VALUES (?, ?, ?)
         ON CONFLICT(project_id, engine) DO UPDATE SET hold_reason = excluded.hold_reason`,
      ).run(projectId, engine, reason)
    },

    /**
     * Limpa a marca e devolve o que havia; `null` se não havia. Na transação,
     * dois pedidos simultâneos (Continuar e a subida, por exemplo) não levam a
     * mesma interrupção duas vezes.
     */
    takeInterruption: db.transaction((projectId: number, engine: string, deliveryLocalId?: string, tabId?: string): (TerminalStateRow & { deliveryId?: string }) | null => {
      const row = get(projectId, engine,tabId)
      if (row.interruptedAt == null) return null
      if (isExtra(db,tabId)) {
        const deliveryId = randomUUID()
        db.prepare(`UPDATE terminal_state_v2 SET interrupted_at=NULL, interrupted_local_id=NULL,
          lost_question=NULL, hold_reason=NULL, resume_pending=?, resume_id=?, resume_stage='sending' WHERE tab_id=?`)
          .run(deliveryLocalId ?? null,deliveryId,tabId)
        return {...row,deliveryId}
      }
      clearSql.run(projectId, engine)
      // Só o resultado confirma a retomada. O envio ao processo é assíncrono.
      if (deliveryLocalId) {
        const deliveryId = randomUUID()
        db.prepare(`UPDATE terminal_state SET resume_pending=?, resume_id=?, resume_stage='sending'
          WHERE project_id=? AND engine=?`).run(deliveryLocalId, deliveryId, projectId, engine)
        return { ...row, deliveryId }
      }
      return row
    }),

    // Um registro por terminal. A aceitação local não comprova o efeito externo.
    acceptDelivery(id: string, tabId?: string): void {
      if (isExtra(db,tabId)) {
        db.prepare("UPDATE terminal_state_v2 SET resume_stage='accepted' WHERE tab_id=? AND resume_id=? AND resume_stage='sending'").run(tabId,id)
        return
      }
      db.prepare("UPDATE terminal_state SET resume_stage='accepted' WHERE resume_id=? AND resume_stage='sending'").run(id)
    },

    failDelivery: db.transaction((projectId: number, engine: string, localId: string, question: Question[] | null) => {
      markInterruptedSql(db, projectId, engine, localId, question)
      const extra = extraOfSession(db,localId)
      if (extra) {
        db.prepare("UPDATE terminal_state_v2 SET resume_stage='failed',hold_reason='failed' WHERE tab_id=?").run(extra)
        return
      }
      db.prepare("UPDATE terminal_state SET resume_stage='failed', hold_reason='failed' WHERE project_id=? AND engine=?")
        .run(projectId, engine)
    }),

    settleDelivery(projectId: number, engine: string, stage: 'result' | 'operator' = 'result'): void {
      db.prepare('UPDATE terminal_state SET resume_pending=NULL, resume_stage=? WHERE project_id=? AND engine=? AND resume_pending IS NOT NULL')
        .run(stage, projectId, engine)
    },

    clearInterruption(projectId: number, engine: string, tabId?: string): void {
      if (isExtra(db,tabId)) {
        db.prepare('UPDATE terminal_state_v2 SET interrupted_at=NULL,interrupted_local_id=NULL,lost_question=NULL,hold_reason=NULL WHERE tab_id=?').run(tabId)
        return
      }
      clearSql.run(projectId, engine)
    },

    bumpResume(projectId: number, engine: string, tabId?: string): void {
      if (isExtra(db,tabId)) {
        db.prepare('UPDATE terminal_state_v2 SET resume_count=resume_count+1 WHERE tab_id=?').run(tabId)
        return
      }
      db.prepare(
        `INSERT INTO terminal_state (project_id, engine, resume_count) VALUES (?, ?, 1)
         ON CONFLICT(project_id, engine) DO UPDATE SET resume_count = resume_count + 1`,
      ).run(projectId, engine)
    },

    resetResume(projectId: number, engine: string, tabId?: string): void {
      if (isExtra(db,tabId)) {
        db.prepare('UPDATE terminal_state_v2 SET resume_count=0 WHERE tab_id=?').run(tabId)
        return
      }
      db.prepare(`UPDATE terminal_state SET resume_count = 0 WHERE project_id = ? AND engine = ?`).run(projectId, engine)
    },

    /**
     * Grava o limite de uso que o terminal bateu agora. A ação volta a `none`
     * (o operador decide de novo) e não toca na marca do reinício, nos
     * interruptores nem em `limit_tries`.
     */
    recordUsageLimit: db.transaction((projectId: number, engine: string, p: { resetsAt: number | null; origin: LimitOrigin }, tabId?: string) => {
      updateState(projectId,engine,tabId,"limit_hit_at=datetime('now'), limit_resets_at=?, limit_action='none', limit_origin=?",
        [p.resetsAt,p.origin],true)
      return get(projectId,engine,tabId)
    }),

    setLimitAction(projectId: number, engine: string, action: LimitAction, tabId?: string): void {
      updateState(projectId,engine,tabId,'limit_action=?',[action])
    },

    takeLimit: db.transaction((projectId: number, engine: string, tabId?: string): TerminalStateRow | null => {
      const row = get(projectId, engine,tabId)
      if (row.limitHitAt == null) return null
      clearLimit(projectId,engine,tabId)
      return row
    }),

    clearLimit,

    bumpLimitTries(projectId: number, engine: string, tabId?: string): void {
      updateState(projectId,engine,tabId,'limit_tries=limit_tries+1',[],true)
    },

    resetLimitTries(projectId: number, engine: string, tabId?: string): void {
      updateState(projectId,engine,tabId,'limit_tries=0')
    },

    /** Terminais com limite ativo e retomada armada. */
    listArmed(): TerminalStateRow[] {
      return (selectByAction.all('armed') as RawRow[]).map(fromRaw)
        .concat(this.extras().filter(r => r.limitHitAt != null && r.limitAction === 'armed'))
    },

    /** Terminais com limite ativo e aviso adiado até a reabertura. */
    listSnoozed(): TerminalStateRow[] {
      return (selectByAction.all('snoozed') as RawRow[]).map(fromRaw)
        .concat(this.extras().filter(r => r.limitHitAt != null && r.limitAction === 'snoozed'))
    },

    /**
     * Inicia (ou substitui) o goal do terminal: ativo, sem turnos e sem
     * evidência. Não toca nos interruptores, na marca do reinício nem no limite.
     */
    startGoal(projectId:number,engine:string,criterion:string) {
      updateState(projectId,engine,goalTabId,`goal_criterion=?,goal_status='active',goal_pause_reason=NULL,
        goal_turns=0,goal_evidence=NULL,goal_started_at=datetime('now')`,[criterion],true)
    },
    setGoalStatus(projectId:number,engine:string,status:GoalStatus,pause?:GoalPause|null) {
      if (get(projectId,engine).goalCriterion != null)
        updateState(projectId,engine,goalTabId,'goal_status=?,goal_pause_reason=?',[status,status==='paused'?pause??null:null])
    },
    resumeGoal(projectId:number,engine:string) {
      if (get(projectId,engine).goalCriterion != null)
        updateState(projectId,engine,goalTabId,"goal_status='active',goal_pause_reason=NULL,goal_turns=0")
    },
    bumpGoalTurn(projectId:number,engine:string) {
      if (get(projectId,engine).goalCriterion != null)
        updateState(projectId,engine,goalTabId,'goal_turns=goal_turns+1')
      return get(projectId,engine).goalTurns
    },
    finishGoal(projectId:number,engine:string,evidence:string) {
      if (get(projectId,engine).goalCriterion != null)
        updateState(projectId,engine,goalTabId,"goal_status='done',goal_pause_reason=NULL,goal_evidence=?",[evidence])
    },
    restoreGoal(projectId:number,engine:string,snap:Pick<TerminalStateRow,
      'goalCriterion' | 'goalStatus' | 'goalPause' | 'goalTurns' | 'goalEvidence' | 'goalStartedAt'>) {
      if (snap.goalCriterion == null) return this.clearGoal(projectId,engine)
      updateState(projectId,engine,goalTabId,`goal_criterion=?,goal_status=?,goal_pause_reason=?,goal_turns=?,
        goal_evidence=?,goal_started_at=?`,[snap.goalCriterion,snap.goalStatus,snap.goalPause,snap.goalTurns,snap.goalEvidence,snap.goalStartedAt])
    },
    clearGoal(projectId:number,engine:string) {
      updateState(projectId,engine,goalTabId,`goal_criterion=NULL,goal_status=NULL,goal_pause_reason=NULL,
        goal_turns=0,goal_evidence=NULL,goal_started_at=NULL`)
    },
  }
}

export type TerminalStateStore = ReturnType<typeof createTerminalStateStore>

export function toDto(row: TerminalStateRow): TerminalStateDto {
  let interruption: TerminalStateDto['interruption'] = null
  if (row.interruptedAt != null) {
    interruption = { at: row.interruptedAt, reason: row.holdReason ?? 'queued' }
    if (row.lostQuestion) interruption.question = row.lostQuestion
  }
  let usageLimit: TerminalStateDto['usageLimit'] = null
  if (row.limitHitAt != null) {
    usageLimit = {
      hitAt: row.limitHitAt,
      resetsAt: row.limitResetsAt,
      action: row.limitAction,
      // recordUsageLimit sempre grava a origem; ausente no banco, vale a do operador.
      origin: row.limitOrigin ?? 'operator',
    }
  }
  const goal: TerminalStateDto['goal'] = row.goalCriterion != null && row.goalStatus != null
    ? {
        criterion: row.goalCriterion, status: row.goalStatus,
        pause: row.goalStatus === 'paused' ? row.goalPause : null,
        turns: row.goalTurns, max: GOAL_MAX_TURNS, evidence: row.goalEvidence,
      }
    : null
  return {
    projectId: row.projectId, engine: row.engine, autostart: row.autostart, autoResume: row.autoResume,
    interruption, autoResumeLimit: row.autoResumeLimit, usageLimit, taskResults: [], taskResultsHeld: false, wakeRequests: [], goal,
  }
}

/**
 * Queda brusca (SIGKILL, crash, OOM): não houve encerramento para registrar
 * nada, então quem ficou persistido como `working` estava no meio de um turno.
 * Roda na subida, ANTES do gerenciador de sessões, que reescreve esses status.
 * A pergunta aberta vem de `sessions.pending_question`. Devolve quantas marcou.
 */
export function captureCrashed(db: Db): number {
  const rows = db.prepare(
    `SELECT local_id, project_id, engine, pending_question FROM sessions
      WHERE status = 'working' ORDER BY updated_at, rowid`,
  ).all() as { local_id: string; project_id: number; engine: string; pending_question: string | null }[]
  return db.transaction(() => {
    // Se uma queda aconteceu no meio da retomada, a CLI pode ter executado
    // efeitos externos. Preservar a pergunta pendente e exigir conferência.
    const uncertain = ['terminal_state', ...(migrated(db) ? ['terminal_state_v2'] : [])].flatMap(table =>
      db.prepare(`UPDATE ${table}
      SET interrupted_at = datetime('now'), interrupted_local_id = resume_pending,
          hold_reason = 'uncertain', resume_stage = 'uncertain', resume_pending = NULL
      WHERE resume_pending IS NOT NULL AND interrupted_at IS NULL
        ${table === 'terminal_state' ? '' : 'AND tab_id IN (SELECT tab_id FROM terminal_tabs WHERE is_default=0)'}
      RETURNING project_id, engine, interrupted_local_id`).all()) as
      { project_id: number; engine: string; interrupted_local_id: string }[]
    const pending = new Set(uncertain.map(r => r.interrupted_local_id))
    for (const r of rows) {
      if (pending.has(r.local_id)) {
        if (!parseQuestions(r.pending_question)?.length) continue
        const extra = extraOfSession(db,r.local_id)
        if (extra) db.prepare("UPDATE terminal_state_v2 SET lost_question=?, hold_reason='question' WHERE tab_id=?")
          .run(r.pending_question,extra)
        else db.prepare(
          "UPDATE terminal_state SET lost_question=?, hold_reason='question' WHERE project_id=? AND engine=?",
        ).run(r.pending_question, r.project_id, r.engine)
      } else markInterruptedSql(db, r.project_id, r.engine, r.local_id, parseQuestions(r.pending_question))
    }
    return new Set([...pending, ...rows.map(r => r.local_id)]).size
  })()
}
