import { isExtra, resolveStored } from '../tabs/store.js'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Db } from '../db.js'
import { createProjectsService } from '../projects.js'
import { canAccessProject, requireProjectAccess, terminalStateFor } from '../auth/guards.js'
import { hasEngine } from '../engine/index.js'
import { errorBody, fail, UserError } from '../user-error.js'
import type { RestartService } from '../restart/boot.js'
import type { UsageLimitService } from '../limit/usage-limit.js'
import type { TaskWake } from '../delegate/task-wake.js'
import type { WakeOffline } from '../delegate/wake-offline.js'
import type { GoalService } from '../goal/goal.js'

/** Ações sobre o aviso do limite de uso. */
const LIMIT_ACTIONS = ['arm', 'snooze', 'cancel', 'continue'] as const
type LimitActionBody = typeof LIMIT_ACTIONS[number]
/** Recusas do serviço do limite que são estado do terminal, não falha: 409. */
const LIMIT_CONFLICTS = new Set(['no_usage_limit', 'reset_unknown', 'session_busy'])

/** Ações sobre o cartão do terminal offline. */
const WAKE_ACTIONS = ['wake', 'leave', 'cancel'] as const
type WakeActionBody = typeof WAKE_ACTIONS[number]
/** Recusas do acordar que são estado do terminal, não falha: 409. */
const WAKE_CONFLICTS = new Set(['shutting_down', 'wake_gone', 'wake_engine_blocked'])
/** Id de projeto ou de tarefa. */
const isId = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0

/**
 * Reinício sem prejuízo e limite de uso, por terminal (projeto + motor): os
 * interruptores, o Continuar e o fechar do aviso do reinício, as ações sobre o
 * aviso do limite, o Continuar e o × do aviso de resultado de tarefa delegada, as
 * ações do cartão do terminal offline e a lista que a interface lê ao abrir. As
 * mudanças vão às telas pelos próprios serviços, como `{ type: 'terminal_state',
 * state }`.
 */
export function registerTerminalStateRoutes(
  app: FastifyInstance,
  deps: {
    db: Db; restart: RestartService; limit: UsageLimitService
    extraGoal?: (id:string)=>Pick<GoalService,'onTaskResultsDismissed'>
    taskWake: Pick<TaskWake, 'continueNow' | 'dismiss'>
    goal: Pick<GoalService, 'onTaskResultsDismissed'>
    wakeOffline: Pick<WakeOffline, 'wake' | 'leave' | 'cancel'>
  },
) {
  const projects = createProjectsService(deps.db)

  /** Valida projeto, acesso e motor. Devolve o alvo ou `undefined` (resposta já enviada). */
  const target = (req: FastifyRequest, reply: FastifyReply): { projectId: number; engine: string; tabId?: string } | undefined => {
    const params = req.params as { id: string; engine: string }
    const id = Number(params.id)
    if (!Number.isSafeInteger(id) || id <= 0) { reply.code(400).send({ error: 'id inválido' }); return undefined }
    if (!requireProjectAccess(req, reply, id)) return undefined
    if (!hasEngine(params.engine)) { reply.code(400).send({ error: 'unknown_engine' }); return undefined }
    if (!projects.get(id)) { reply.code(404).send(fail('project_not_found', 'projeto não existe')); return undefined }
    const {tabId} = {...req.query as {tabId?:string}, ...req.body as {tabId?:string}}
    try { resolveStored(deps.db,id,params.engine,tabId) }
    catch (err) { reply.code(409).send(errorBody(err)); return }
    return { projectId: id, engine: params.engine, tabId: isExtra(deps.db,tabId) ? tabId : undefined }
  }

  /**
   * Serviço encerrando: a marca que o encerramento acabou de gravar não pode sair
   * agora. Devolve `true` se já respondeu o 409.
   */
  const refuseWhileShuttingDown = (reply: FastifyReply): boolean => {
    if (!deps.restart.isShuttingDown()) return false
    reply.code(409).send(fail('shutting_down', 'o Claudinei está reiniciando; tente de novo quando ele voltar'))
    return true
  }

  app.get('/api/terminals/state', async (req) =>
    deps.restart.list().filter((s) => canAccessProject(req.authUser, s.projectId)).map((s) => terminalStateFor(req.authUser, s, deps.db)))

  app.patch('/api/projects/:id/terminals/:engine/restart', async (req, reply) => {
    const t = target(req, reply)
    if (!t) return
    const body = (req.body ?? {}) as { autostart?: unknown; autoResume?: unknown; autoResumeLimit?: unknown }
    const prefs: { autostart?: boolean; autoResume?: boolean; autoResumeLimit?: boolean } = {}
    for (const key of ['autostart', 'autoResume', 'autoResumeLimit'] as const) {
      if (body[key] === undefined) continue
      if (typeof body[key] !== 'boolean') return reply.code(400).send({ error: `${key} deve ser booleano` })
      prefs[key] = body[key]
    }
    if (Object.keys(prefs).length === 0) {
      return reply.code(400).send({ error: 'informe autostart, autoResume ou autoResumeLimit (booleano)' })
    }
    return terminalStateFor(req.authUser, deps.restart.setPrefs(t.projectId, t.engine, prefs,t.tabId), deps.db)
  })

  app.post('/api/projects/:id/terminals/:engine/continue', async (req, reply) => {
    const t = target(req, reply)
    if (!t) return
    if (refuseWhileShuttingDown(reply)) return
    try {
      if (!deps.restart.resumeTerminal(t.projectId, t.engine,{tabId:t.tabId})) {
        return reply.code(409).send(fail('nothing_to_continue', 'não há trabalho interrompido para continuar'))
      }
    } catch (err) {
      // Sessão no meio de um turno: a marca fica, e o operador tenta quando o turno acabar.
      if (err instanceof UserError && err.code === 'session_busy') return reply.code(409).send(errorBody(err))
      // O revive (ou o envio) falhou: a marca fica, e o erro vai à tela como no revive comum.
      return reply.code(400).send(errorBody(err))
    }
    return { ok: true }
  })

  /**
   * Ações sobre o aviso do limite de uso: armar a retomada na reabertura, adiar
   * o aviso até ela, cancelar (de armado ou adiado o aviso volta; de `none` ele
   * sai) e continuar agora. Devolve o estado do terminal; o serviço já o
   * publicou às telas.
   */
  app.post('/api/projects/:id/terminals/:engine/limit', async (req, reply) => {
    const t = target(req, reply)
    if (!t) return
    const extra = t.tabId
    const action = ((req.body ?? {}) as { action?: unknown }).action
    if (typeof action !== 'string' || !(LIMIT_ACTIONS as readonly string[]).includes(action)) {
      return reply.code(400).send({ error: `action deve ser ${LIMIT_ACTIONS.join(', ')}` })
    }
    // Encerrando, o relógio do limite já parou: o que o operador decidir agora
    // fica para depois que o Claudinei voltar, como no Continuar do reinício.
    if (refuseWhileShuttingDown(reply)) return
    try {
      switch (action as LimitActionBody) {
        case 'arm': deps.limit.arm(t.projectId, t.engine, extra); break
        case 'snooze': deps.limit.snooze(t.projectId, t.engine, extra); break
        case 'cancel': deps.limit.cancel(t.projectId, t.engine, extra); break
        case 'continue':
          // `false` é o serviço encerrando (como no Continuar do reinício) ou,
          // fora dele, outro caminho que já levou o limite.
          if (!deps.limit.continueNow(t.projectId, t.engine, extra)) {
            if (refuseWhileShuttingDown(reply)) return
            return reply.code(409).send(fail('no_usage_limit', 'o terminal não está no limite de uso'))
          }
          break
      }
    } catch (err) {
      if (err instanceof UserError && LIMIT_CONFLICTS.has(err.code)) return reply.code(409).send(errorBody(err))
      // O revive (ou o envio) falhou: o aviso fica, e o erro vai à tela como no revive comum.
      return reply.code(400).send(errorBody(err))
    }
    // Decorado, como o que vai às telas: com os resultados de tarefa pendentes.
    return terminalStateFor(req.authUser, deps.restart.state(t.projectId, t.engine, extra), deps.db)
  })

  app.delete('/api/projects/:id/terminals/:engine/interruption', async (req, reply) => {
    const t = target(req, reply)
    if (!t) return
    if (refuseWhileShuttingDown(reply)) return
    deps.restart.dismiss(t.projectId, t.engine,t.tabId)
    return { ok: true }
  })

  /**
   * O Continuar do aviso "A tarefa terminou": sobe o terminal se ele estiver
   * parado e entrega os resultados pendentes pelo árbitro. Encerrando, 409
   * `shutting_down` (o pendente fica para a próxima subida); sem nada pendente,
   * 409 `nothing_to_continue`. O serviço devolve `false` nos dois casos, por
   * isso o encerramento é conferido antes.
   */
  app.post('/api/projects/:id/terminals/:engine/task-results/continue', async (req, reply) => {
    const t = target(req, reply)
    if (!t) return
    if (refuseWhileShuttingDown(reply)) return
    try {
      if (!deps.taskWake.continueNow(t.projectId, t.engine,t.tabId)) {
        if (refuseWhileShuttingDown(reply)) return
        return reply.code(409).send(fail('nothing_to_continue', 'não há resultado de tarefa esperando'))
      }
    } catch (err) {
      // O revive falhou: o aviso fica, e o erro vai à tela como no revive comum.
      return reply.code(400).send(errorBody(err))
    }
    return { ok: true }
  })

  /**
   * O × do aviso: os resultados pendentes do terminal são dispensados (seguem
   * em list_tasks). O goal que esperava por eles pausa por operador — só se
   * algum foi dispensado de fato. Encerrando, 409 `shutting_down`, como o
   * Continuar: o pendente fica para a próxima subida.
   */
  app.delete('/api/projects/:id/terminals/:engine/task-results', async (req, reply) => {
    const t = target(req, reply)
    if (!t) return
    if (refuseWhileShuttingDown(reply)) return
    const id=t.tabId
    if (deps.taskWake.dismiss(t.projectId, t.engine,id) > 0) (id?deps.extraGoal?.(id):deps.goal)?.onTaskResultsDismissed(t.projectId, t.engine)
    return { ok: true }
  })

  /**
   * O cartão "B está offline, posso acordar?": `:id/:engine` é o terminal que
   * pediu (A), e o corpo traz o destino (B) e os pedidos listados. Só um usuário
   * decide, com acesso aos dois: o token de serviço é o do agente, que não pode
   * se autorizar. O plugin já o recusa fora dos prefixos dele; a conferência
   * daqui não depende da URL. Sem autenticação ligada, vale a regra dos guards.
   */
  app.post('/api/projects/:id/terminals/:engine/wake-request', async (req, reply) => {
    if (req.authUser && req.authUser.kind !== 'user') return reply.code(403).send({ error: 'user_only' })
    const t = target(req, reply)
    if (!t) return
    const body = (req.body ?? {}) as { projectId?: unknown; action?: unknown; ids?: unknown; engine?: unknown; revision?: unknown }
    const { projectId, ids, engine, revision } = body
    if (revision !== undefined && typeof revision !== 'string') return reply.code(400).send({ error: 'revision inválida' })
    if (!isId(projectId)) return reply.code(400).send({ error: 'projectId inválido' })
    if (typeof body.action !== 'string' || !(WAKE_ACTIONS as readonly string[]).includes(body.action)) {
      return reply.code(400).send({ error: `action deve ser ${WAKE_ACTIONS.join(', ')}` })
    }
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every(isId)) {
      return reply.code(400).send({ error: 'ids deve ser uma lista de ids de tarefa' })
    }
    if (engine !== undefined && typeof engine !== 'string') return reply.code(400).send({ error: 'engine deve ser texto' })
    if (!requireProjectAccess(req, reply, projectId)) return
    try {
      switch (body.action as WakeActionBody) {
        case 'wake': deps.wakeOffline.wake(t, projectId, ids, engine, revision); break
        case 'leave': deps.wakeOffline.leave(t, projectId, ids, revision); break
        case 'cancel': {
          const result = deps.wakeOffline.cancel(t, projectId, ids, revision)
          if (result.cancelled.length === 0) return reply.code(409).send(fail('already_delivered', 'estes pedidos já foram entregues'))
          return result
        }
      }
    } catch (err) {
      if (err instanceof UserError && WAKE_CONFLICTS.has(err.code)) return reply.code(409).send(errorBody(err))
      // Motor indisponível, ou a subida falhou: o cartão fica, com o motivo.
      return reply.code(400).send(errorBody(err))
    }
    return { ok: true }
  })
}
