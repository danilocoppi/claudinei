import { createUsersService } from '../auth/users.js'
import { checkSelection } from '../engine/selection.js'
import { resolveStored } from '../tabs/store.js'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Db } from '../db.js'
import { createProjectsService } from '../projects.js'
import { canAccessProject, requireProjectAccess } from '../auth/guards.js'
import { hasEngine } from '../engine/index.js'
import { errorBody, fail, UserError } from '../user-error.js'
import type { BranchService } from '../branch/service.js'
import { canFork } from '../branch/fork.js'

/**
 * Recusas que são o estado do terminal, não falha: já há lateral, nada para
 * copiar, volta da conversa em curso ou ainda sem a primeira resposta, o
 * desfazer escrevendo na pasta, ou o motor de destino da troca indisponível,
 * trabalhando ou no limite.
 */
const CONFLICTS = new Set(['tab_ambiguous', 'side_exists', 'no_conversation', 'rewind_in_progress', 'undo_writing', 'rewind_pending', 'handoff_engine_unavailable', 'handoff_target_busy', 'handoff_target_limited'])

/** Status HTTP de um erro do serviço da lateral. */
const statusOf = (err: unknown): number => {
  if (!(err instanceof UserError)) return 400
  if (CONFLICTS.has(err.code)) return 409
  if (err.code === 'side_not_found' || err.code === 'project_not_found') return 404
  if (err.code === 'fork_admin_only') return 403
  return 400
}

/**
 * A conversa lateral (`/side`, `/btw`) por terminal (projeto + motor): abrir,
 * conversar, interromper, fechar e o estado que a interface lê ao recarregar.
 * As mudanças vão às telas pelo próprio serviço, como `side_state` e
 * `side_event`, sempre com o `projectId` (o filtro por usuário do ws).
 *
 * E o ramo (`/fork`): cria o terminal irmão com a cópia da conversa; e a troca
 * de motor (⇄): continua a conversa noutro motor do mesmo terminal.
 */
export function registerBranchRoutes(app: FastifyInstance, deps: { db: Db; branch: BranchService }) {
  const projects = createProjectsService(deps.db)

  /** Valida projeto, acesso e motor (do corpo ou da query). Devolve o alvo ou `undefined` (resposta já enviada). */
  const target = (req: FastifyRequest, reply: FastifyReply, engine: unknown): { projectId: number; engine: string;tabId?:string } | undefined => {
    const id = Number((req.params as { id: string }).id)
    if (!Number.isSafeInteger(id) || id <= 0) { reply.code(400).send({ error: 'id inválido' }); return undefined }
    if (!requireProjectAccess(req, reply, id)) return undefined
    if (typeof engine !== 'string' || !hasEngine(engine)) { reply.code(400).send({ error: 'unknown_engine' }); return undefined }
    if (!projects.get(id)) { reply.code(404).send(fail('project_not_found', 'projeto não existe')); return undefined }
    if (!req.routeOptions.url?.includes('/side')) return {projectId:id,engine}
    const input = {...req.query as {tabId?:string},...req.body as {tabId?:string}}
    try { return {projectId:id, engine,tabId:projects.extraTab(id,engine,input.tabId)} }
    catch (err) { reply.code(409).send(errorBody(err)); return }
  }
  const body = (req: FastifyRequest) => (req.body ?? {}) as Record<string, unknown>
  const queryEngine = (req: FastifyRequest) => (req.query as { engine?: unknown } | undefined)?.engine

  app.get('/api/conversation-links', async req=>{
    const rows=deps.db.prepare(`SELECT child,parent,kind,turn,at,source_project AS source,destination
      FROM conversation_links ORDER BY rowid DESC LIMIT 2000`).all() as Array<{
        child:string;source:number;destination:number;kind:string;parent:string
      }>
    return rows.filter(r=>canAccessProject(req.authUser,r.source)&&canAccessProject(req.authUser,r.destination)
      ).reverse()
  })

  app.get('/api/projects/:id/side', async (req, reply) => {
    const t = target(req, reply, queryEngine(req))
    if (!t) return
    return deps.branch.side.snapshot(t.projectId, t.engine,t.tabId) ?? { side: null, events: [] }
  })

  app.post('/api/projects/:id/side', async (req, reply) => {
    const b = body(req)
    const t = target(req, reply, b.engine)
    if (!t) return
    if (b.text !== undefined && typeof b.text !== 'string') return reply.code(400).send({ error: 'text deve ser texto' })
    if (b.replace !== undefined && typeof b.replace !== 'boolean') return reply.code(400).send({ error: 'replace deve ser booleano' })
    try {
      const side = await deps.branch.side.open(t.projectId, t.engine, (b.text as string | undefined) ?? null, { replace: b.replace === true,tabId:t.tabId })
      return reply.code(201).send(side)
    } catch (err) {
      return reply.code(statusOf(err)).send(errorBody(err))
    }
  })

  app.post('/api/projects/:id/side/message', async (req, reply) => {
    const b = body(req)
    const t = target(req, reply, b.engine)
    if (!t) return
    if (typeof b.text !== 'string' || !b.text.trim()) return reply.code(400).send({ error: 'text vazio' })
    try {
      deps.branch.side.send(t.projectId, t.engine, b.text,t.tabId)
    } catch (err) {
      return reply.code(statusOf(err)).send(errorBody(err))
    }
    return reply.code(204).send()
  })

  app.post('/api/projects/:id/side/interrupt', async (req, reply) => {
    const t = target(req, reply, body(req).engine)
    if (!t) return
    try {
      await deps.branch.side.interrupt(t.projectId, t.engine,t.tabId)
    } catch (err) {
      return reply.code(statusOf(err)).send(errorBody(err))
    }
    return reply.code(204).send()
  })

  app.delete('/api/projects/:id/side', async (req, reply) => {
    const t = target(req, reply, queryEngine(req))
    if (!t) return
    await deps.branch.side.close(t.projectId, t.engine,{tabId:t.tabId})
    return reply.code(204).send()
  })

  /**
   * `/fork [nome]`: o terminal irmão, logo abaixo do original, com a cópia da
   * conversa do motor até o último turno fechado. Criar terminal é de admin.
   */
  app.post('/api/projects/:id/fork', async (req, reply) => {
    if (!canFork(req.authUser)) return reply.code(403).send(fail('fork_admin_only', 'Só um administrador pode criar terminais'))
    const b = body(req)
    const t = target(req, reply, b.engine)
    if (!t) return
    if (b.name !== undefined && typeof b.name !== 'string') return reply.code(400).send({ error: 'name deve ser texto' })
    try {
      const r = await deps.branch.fork({ projectId: t.projectId, engine: t.engine, tabId:(req.query as {tabId?:string}).tabId, name: b.name as string | undefined, user: req.authUser })
      return reply.code(201).send(r)
    } catch (err) {
      return reply.code(statusOf(err)).send(errorBody(err))
    }
  })

  /**
   * ⇄ Continuar noutro motor: o pacote da conversa de `from` abre uma conversa
   * nova em `to` (o destino ocioso é encerrado antes). Responde com a sessão
   * do destino.
   */
  const users=createUsersService(deps.db)
  for (const action of ['preview','confirm','status'] as const) {
    app.post('/api/projects/:id/handoff/'+action, async (req,reply)=>{
      reply.header('Cache-Control','no-store')
      if(action!=='status' && process.env.CLAUDINEI_TRANSFER==='0') return reply.code(409).send({error:'transfer_disabled'})
      const t=target(req,reply,body(req).from)
      if(!t) return
      if(req.authUser?.kind!=='user') return reply.code(403).send()
      const owner=req.authUser.id
      const allowed=()=>{
        const u=users.get(owner)
        return !!u && req.accessAllowed?.()!==false && (u.isAdmin || u.projectIds.includes(t.projectId))
      }
      try {
        const result=await deps.branch.transfer(action,{projectId:t.projectId,owner,allowed},req.body)
        if(!allowed()) return reply.code(403).send()
        return result
      } catch(err) {
        return reply.code(409).send(err instanceof UserError ? {error:err.code,params:err.params} : {error:'transfer_changed'})
      }
    })
  }

  app.post('/api/projects/:id/handoff', async (req, reply) => {
    const b = body(req)
    const t = target(req, reply, b.from)
    if (!t) return
    if (typeof b.to !== 'string' || !b.to) return reply.code(400).send({ error: 'to deve ser texto' })
    if (b.brief !== undefined && (typeof b.brief !== 'string' || !b.brief.trim() || b.brief.length > 12000)) {
      return reply.code(400).send({ error: 'invalid_brief' })
    }
    try {
      // Confira a escolha herdada antes de encerrar o destino ocioso.
      if (hasEngine(b.to) && b.to !== t.engine) {
        resolveStored(deps.db, t.projectId, b.to)
        const prefs = deps.db.prepare(`SELECT model, effort FROM sessions WHERE project_id=? AND engine=?
          ORDER BY (status IN ('starting','idle','working','needs_attention')) DESC, updated_at DESC, rowid DESC LIMIT 1`)
          .get(t.projectId,b.to) as {model:string|null;effort:string|null}|undefined
        const project = projects.get(t.projectId)
        checkSelection(b.to, {
          model: prefs?.model || (b.to === 'claude' ? project?.claudeModel : undefined),
          effort: prefs?.effort || (b.to === 'claude' ? project?.claudeEffort : undefined),
        })
      }
      const session = await deps.branch.switchEngine({ projectId: t.projectId, from: t.engine, to: b.to,
        ...(typeof b.brief === 'string' ? { brief: b.brief.trim() } : {}) })
      return reply.code(201).send(session)
    } catch (err) {
      // O `stop` do destino que falha (sem código) é do servidor, não do pedido.
      return reply.code(err instanceof UserError ? statusOf(err) : 500).send(errorBody(err))
    }
  })
}
