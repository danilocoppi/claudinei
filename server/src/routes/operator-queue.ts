import { resolveStored, isExtra } from '../tabs/store.js'
import { withDictation } from '../../../shared/speech.js'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Db } from '../db.js'
import { createProjectsService } from '../projects.js'
import { requireProjectAccess } from '../auth/guards.js'
import { hasEngine } from '../engine/index.js'
import { errorBody, fail, UserError } from '../user-error.js'
import type { OperatorQueueService, OperatorQueueStore, QueueDto, QueueVia } from '../queue/operator-queue.js'

/**
 * A fila do operador de um terminal (projeto + motor): ver, acrescentar, editar,
 * reordenar, remover, "enviar agora", pausar e retomar. Toda resposta é o DTO
 * da fila; o serviço já o transmitiu às telas (`{ type: 'operator_queue' }`).
 */
export function registerOperatorQueueRoutes(
  app: FastifyInstance,
  deps: { extra?:(tabId:string)=>{queue:OperatorQueueService;store:OperatorQueueStore}; db: Db; queue: OperatorQueueService; store: Pick<OperatorQueueStore, 'terminalOf'> },
) {
  const projects = createProjectsService(deps.db)

  /** Valida projeto, acesso e motor. Devolve o alvo ou `undefined` (resposta já enviada). */
  const target = (req: FastifyRequest, reply: FastifyReply) => {
    const params = req.params as { id: string; engine: string }
    const id = Number(params.id)
    if (!Number.isSafeInteger(id) || id <= 0) { reply.code(400).send({ error: 'id inválido' }); return undefined }
    if (!requireProjectAccess(req, reply, id)) return undefined
    if (!hasEngine(params.engine)) {
      reply.code(400).send(fail('unknown_engine', `motor desconhecido: ${params.engine}`, { engine: params.engine }))
      return undefined
    }
    if (!projects.get(id)) { reply.code(404).send(fail('project_not_found', 'projeto não existe')); return undefined }
    try {
      const input = {...req.query as {tabId?:string},...req.body as {tabId?:string}}
      const tab = resolveStored(deps.db,id,params.engine,input.tabId)
      const scoped = tab && isExtra(deps.db,tab.tabId) ? deps.extra?.(tab.tabId) : deps
      if (!scoped) { reply.code(409).send({error:'tab_unavailable'}); return }
      return {projectId:id, engine:params.engine, queue:scoped.queue, store:scoped.store}
    } catch (error) { reply.code(409).send(errorBody(error)); return }
  }

  /**
   * O item da URL, conferido contra o terminal da URL: item de outro terminal
   * (ou que não existe) é 404, para ninguém mexer na fila alheia pelo id.
   */
  const itemOf = (req: FastifyRequest, reply: FastifyReply) => {
    const t = target(req, reply)
    if (!t) return undefined
    const itemId = Number((req.params as { itemId: string }).itemId)
    if (!Number.isSafeInteger(itemId) || itemId <= 0) { reply.code(400).send({ error: 'id de item inválido' }); return undefined }
    const owner = t.store.terminalOf(itemId)
    if (!owner || owner.projectId !== t.projectId || owner.engine !== t.engine) {
      reply.code(404).send(fail('queue_item_not_found', `item ${itemId} não está na fila`))
      return undefined
    }
    return { itemId, ...t }
  }

  /** Erro de tela vira 400 com o código; o item que sumiu no meio, 404. */
  const run = (reply: FastifyReply, fn: () => QueueDto, okCode = 200): QueueDto | FastifyReply => {
    try {
      const dto = fn()
      return okCode === 200 ? dto : reply.code(okCode).send(dto)
    } catch (err) {
      if (!(err instanceof UserError)) throw err
      return reply.code(err.code === 'queue_item_not_found' ? 404 : 400).send(errorBody(err))
    }
  }

  const base = '/api/projects/:id/terminals/:engine/queue'

  app.get(base, async (req, reply) => {
    const t = target(req, reply)
    if (!t) return
    return t.queue.dto(t.projectId, t.engine)
  })

  app.post(base, async (req, reply) => {
    const t = target(req, reply)
    if (!t) return
    const body = (req.body ?? {}) as { text: string; interrupt?: unknown; via?: QueueVia; dictated?: unknown }
    const {operationId} = body as {operationId?:string}
    const { interrupt, via } = body
    const text = withDictation(body.text, body.dictated)
    if(operationId!==undefined){
      if(typeof operationId!=='string' || !/^[0-9a-f-]{36}$/i.test(operationId) ||
         interrupt!==undefined && (!interrupt || typeof interrupt!=='string')) return reply.code(400).send({})
      const owner='queue:'+(req.authUser?.kind==='user'?req.authUser.id:0)
      try{
        const {receipt,queue}=t.queue.appendOnce(t.projectId,t.engine,text,via,interrupt,
          {owner,operationId,command:[t.projectId,t.engine,(req.query as {tabId?:string}).tabId,text,via,interrupt]})
        if(receipt.state!=='confirmed')return reply.code(409).send(receipt)
        return reply.code(201).send({...queue,receipt})
      }catch(err){
        if(err instanceof UserError)return reply.code(400).send(errorBody(err))
        throw err
      }
    }
    if (interrupt !== undefined) {
      if (typeof interrupt !== 'string' || !interrupt) return reply.code(400).send({ error: 'invalid_session' })
      return run(reply, () => t.queue.interruptAndSend(t.projectId, t.engine, interrupt, text), 201)
    }
    // O serviço recusa o que não é texto (queue_item_empty), como o vazio, e a
    // origem desconhecida (queue_item_via). Sem `via`: enfileirado de propósito.
    return run(reply, () => t.queue.add(t.projectId, t.engine, text, via), 201)
  })

  app.put(`${base}/order`, async (req, reply) => {
    const t = target(req, reply)
    if (!t) return
    const { ids } = (req.body ?? {}) as { ids?: unknown }
    return run(reply, () => t.queue.reorder(t.projectId, t.engine, ids as number[]))
  })

  app.post(`${base}/pause`, async (req, reply) => {
    const t = target(req, reply)
    if (!t) return
    return t.queue.pause(t.projectId, t.engine)
  })

  app.post(`${base}/resume`, async (req, reply) => {
    const t = target(req, reply)
    if (!t) return
    return t.queue.resume(t.projectId, t.engine)
  })

  app.patch(`${base}/:itemId`, async (req, reply) => {
    const item = itemOf(req, reply)
    if (!item) return
    const { text, dictated } = (req.body ?? {}) as { text: string; dictated?: unknown }
    return run(reply, () => item.queue.update(item.itemId, withDictation(text, dictated)))
  })

  app.delete(`${base}/:itemId`, async (req, reply) => {
    const item = itemOf(req, reply)
    if (!item) return
    return run(reply, () => item.queue.remove(item.itemId))
  })

  // O navegador já guardou esta versão. Conferir e remover sem ceder a vez
  // ao próximo turno nem apagar uma edição feita por outra janela.
  app.post(`${base}/:itemId/stash`, (req, reply) => {
    const item = itemOf(req, reply)
    if (!item) return
    const saved = req.body as { text?: unknown; dictated?: unknown } | undefined
    const current = item.queue.dto(item.projectId, item.engine).items.find(i => i.id === item.itemId)
    if (!current || current.guidance || current.text !== saved?.text || current.dictated !== saved.dictated) {
      return reply.code(409).send(fail('queue_item_changed', 'A mensagem da fila mudou.'))
    }
    return run(reply, () => item.queue.remove(item.itemId))
  })

  app.post(`${base}/:itemId/send-now`, async (req, reply) => {
    const item = itemOf(req, reply)
    if (!item) return
    return run(reply, () => item.queue.sendNow(item.itemId))
  })
}
