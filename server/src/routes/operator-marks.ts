import { resolveDefault } from '../tabs/store.js'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Db } from '../db.js'
import { createProjectsService } from '../projects.js'
import { markFor, requireProjectAccess } from '../auth/guards.js'
import {
  createMarksService, MARK_ORIGINS, MARK_STATES,
  type MarkOrigin, type MarkState, type NewOperatorMark, type OperatorMark,
} from '../operator-marks.js'

/** O mesmo teto do trecho na interface (QUOTE_LIMIT em web/src/chat/selection.ts). */
export const MARK_QUOTE_MAX = 4000
/** Contexto antes/depois do trecho, para achá-lo de novo na mensagem. */
export const MARK_CONTEXT_MAX = 32

type Checked<T> = { ok: true; value: T } | { ok: false; error: string }

const isState = (v: unknown): v is MarkState => MARK_STATES.includes(v as MarkState)
const isPos = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

/** Corpo do POST: o que não for opcional e válido vira 400 com o campo. */
function checkNewMark(projectId: number, body: Record<string, unknown>): Checked<NewOperatorMark> {
  const { engine, engineSessionId = null, pos = null, quote, prefix = '', suffix = '', origin, state } = body
  if (typeof engine !== 'string' || engine === '') return { ok: false, error: 'engine é obrigatório' }
  if (engineSessionId !== null && typeof engineSessionId !== 'string') return { ok: false, error: 'engineSessionId inválido' }
  if (pos !== null && !isPos(pos)) return { ok: false, error: 'pos precisa ser inteiro ≥ 0' }
  if (typeof quote !== 'string' || quote.length < 1 || quote.length > MARK_QUOTE_MAX) {
    return { ok: false, error: `quote precisa ter de 1 a ${MARK_QUOTE_MAX} caracteres` }
  }
  if (typeof prefix !== 'string' || prefix.length > MARK_CONTEXT_MAX) return { ok: false, error: `prefix com até ${MARK_CONTEXT_MAX} caracteres` }
  if (typeof suffix !== 'string' || suffix.length > MARK_CONTEXT_MAX) return { ok: false, error: `suffix com até ${MARK_CONTEXT_MAX} caracteres` }
  if (!MARK_ORIGINS.includes(origin as never)) return { ok: false, error: 'origin inválido' }
  if (!isState(state)) return { ok: false, error: 'state inválido' }
  const { decision } = body
  if (body.delegatedTaskId !== undefined || (decision !== undefined && (origin !== 'agent_waiting' || state !== 'done'
      || (decision !== 'denied' && decision !== 'conditional' && decision !== 'skipped')))) {
    return { ok: false, error: 'decision inválida' }
  }
  return {
    ok: true,
    value: { projectId, engine, engineSessionId, pos, quote, prefix, suffix, origin: origin as MarkOrigin, state, decision },
  }
}

/**
 * Marcas do operador (ver src/operator-marks.ts). Toda mudança vai às telas como
 * `{ type: 'operator_marks', projectId, engine, marks }`, com a lista inteira do
 * terminal — o WebSocket só entrega a quem tem acesso ao projeto.
 */
export function registerOperatorMarksRoutes(
  app: FastifyInstance,
  deps: { db: Db; progress?:import('../progress.js').ProgressStore; broadcast?: (msg: object) => void },
) {
  const projects = createProjectsService(deps.db)
  const marks = createMarksService(deps.db)
  const send = (projectId: number, engine: string,tabId?:string) =>
    deps.broadcast?.({ type: 'operator_marks', projectId, engine, ...(tabId && {tabId}), marks: marks.list(projectId, engine,tabId) })

  /** Projeto existente e acessível; senão já respondeu 404/403 e devolve null. */
  const projectOf = (req: FastifyRequest, reply: FastifyReply): number | null => {
    const project = projects.get(Number((req.params as { id: string }).id))
    if (!project) { reply.code(404).send({ error: 'projeto não existe' }); return null }
    return requireProjectAccess(req, reply, project.id) ? project.id : null
  }
  /** A marca do `:markId`, se for deste projeto; senão já respondeu 404. */
  const markOf = (req: FastifyRequest, reply: FastifyReply, projectId: number): OperatorMark | null => {
    const mark = marks.get(Number((req.params as { markId: string }).markId))
    if (mark && mark.projectId === projectId) return mark
    reply.code(404).send({ error: 'marca não existe neste projeto' })
    return null
  }
  const address = (req:FastifyRequest,reply:FastifyReply,p:number,e:string) => {
    try {
      const input={...req.query as {tabId?:string},...req.body as {tabId?:string}}
      return projects.extraTab(p,e,input.tabId)
    } catch { reply.code(409).send({code:'tab_unavailable'}); return null }
  }
  const engineOf = (req: FastifyRequest) => String((req.query as { engine?: string }).engine ?? '')

  app.get('/api/projects/:id/marks', async (req, reply) => {
    const projectId = projectOf(req, reply)
    if (projectId === null) return
    const engine = engineOf(req)
    if (!engine) return reply.code(400).send({ error: 'engine é obrigatório' })
    const tabId=address(req,reply,projectId,engine)
    if (tabId===null) return
    return { ...(tabId && {tabId}), marks: marks.list(projectId, engine,tabId).map(m => markFor(req.authUser, m)) }
  })

  app.post('/api/projects/:id/marks', async (req, reply) => {
    const projectId = projectOf(req, reply)
    if (projectId === null) return
    const checked = checkNewMark(projectId, (req.body ?? {}) as Record<string, unknown>)
    if (!checked.ok) return reply.code(400).send({ error: checked.error })
    // Outra tela pode ter negado o item enquanto este menu (ou "Aprovar todos") estava aberto.
    const { origin, state, engine, quote } = checked.value
    const tabId=address(req,reply,projectId,engine)
    if (tabId===null) return
    const revision=(req.body as {waitingRevision?:unknown}).waitingRevision
    if (origin==='agent_waiting' && revision!==undefined) {
      const list=deps.progress?.get(projectId,engine,tabId)
      if (!list || list.waitingIds[list.waiting.indexOf(quote)]!==revision || !list.waiting.includes(quote))
        return reply.code(409).send({code:'waiting_changed',error:'A lista de pendências mudou.'})
    }
    if (origin === 'agent_waiting' && state === 'done' && marks.doneWaiting(projectId, engine,tabId).includes(quote)) {
      return reply.code(409).send({ code: 'waiting_resolved', error: 'Esta pendência já foi resolvida.' })
    }
    const mark = marks.create(checked.value,tabId)
    send(projectId, mark.engine,tabId)
    return mark
  })

  app.patch('/api/projects/:id/marks/:markId', async (req, reply) => {
    const projectId = projectOf(req, reply)
    if (projectId === null) return
    const mark = markOf(req, reply, projectId)
    if (!mark) return
    const tabId=address(req,reply,projectId,mark.engine)
    if (tabId===null) return
    if (marks.tabOf(mark.id)!==(tabId ?? resolveDefault(deps.db,projectId,mark.engine))) return reply.code(404).send({error:'marca não existe nesta aba'})
    const body = (req.body ?? {}) as { state?: unknown; reopen?: unknown; pos?: unknown }
    if (body.state !== undefined) {
      if (!isState(body.state)) return reply.code(400).send({ error: 'state inválido' })
      const updated = marks.setState(mark.id, body.state)
      send(projectId, mark.engine,tabId)
      return { mark: markFor(req.authUser, updated) }
    }
    if (body.reopen !== undefined) {
      if (body.reopen !== true) return reply.code(400).send({ error: 'reopen precisa ser true' })
      const reopened = marks.reopen(mark.id)
      send(projectId, mark.engine,tabId)
      return { mark: markFor(req.authUser, reopened) }
    }
    if (body.pos !== undefined) {
      if (!isPos(body.pos)) return reply.code(400).send({ error: 'pos precisa ser inteiro ≥ 0' })
      // A âncora só grava uma vez: a segunda devolve a marca como está, sem difundir.
      if (marks.setPos(mark.id, body.pos)) send(projectId, mark.engine,tabId)
      return { mark: markFor(req.authUser, marks.get(mark.id)) }
    }
    return reply.code(400).send({ error: 'informe state, reopen ou pos' })
  })

  app.delete('/api/projects/:id/marks/:markId', async (req, reply) => {
    const projectId = projectOf(req, reply)
    if (projectId === null) return
    const mark = markOf(req, reply, projectId)
    if (!mark) return
    const tabId=address(req,reply,projectId,mark.engine)
    if (tabId===null) return
    if (marks.tabOf(mark.id)!==(tabId ?? resolveDefault(deps.db,projectId,mark.engine))) return reply.code(404).send({error:'marca não existe nesta aba'})
    marks.remove(mark.id)
    send(projectId, mark.engine,tabId)
    return reply.code(204).send()
  })

  app.delete('/api/projects/:id/marks', async (req, reply) => {
    const projectId = projectOf(req, reply)
    if (projectId === null) return
    const engine = engineOf(req)
    if (!engine) return reply.code(400).send({ error: 'engine é obrigatório' })
    // Só os feitos se apagam em lote; o `state=done` explícito evita apagar tudo por engano.
    const query = req.query as { state?: string; origin?: string }
    if (query.state !== 'done') return reply.code(400).send({ error: 'só state=done' })
    // `origin` opcional: o "Limpar feitos" do cartão apaga só as do operador (`message`).
    if (query.origin !== undefined && !MARK_ORIGINS.includes(query.origin as never)) {
      return reply.code(400).send({ error: 'origin inválido' })
    }
    const tabId=address(req,reply,projectId,engine)
    if (tabId===null) return
    const removed = marks.clearDone(projectId, engine, query.origin as MarkOrigin | undefined,tabId)
    if (removed > 0) send(projectId, engine,tabId)
    return { removed }
  })
}
