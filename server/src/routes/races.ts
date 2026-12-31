import type { FastifyInstance } from 'fastify'
import { requireAdmin } from '../auth/guards.js'
import { GitError } from '../checkpoint/git.js'
import { errorBody,fail,UserError } from '../user-error.js'
import { createRaces, type RaceDeps } from '../race/service.js'

export function registerRaces(app: FastifyInstance, deps: RaceDeps) {
  const races = createRaces(deps)
  app.addHook('onClose', () => races.close())
  app.register(async (scope) => {
    scope.addHook('preHandler', async (req, reply) => {
      if (!requireAdmin(req, reply)) return reply
      reply.header('Cache-Control', 'no-store')
    })
    scope.setErrorHandler((err, req, reply) => {
      const send=(code:string,message:string)=>reply.code(400).send(fail(code,message))
      if(err instanceof Error && err.message==='filters')return send('race_filters','Os filtros do Git mudaram. Confira a configuração do projeto.')
      if(err instanceof UserError)return reply.code(400).send(errorBody(err))
      if(req.routeOptions.url?.endsWith('/choose')){
        const {id}=req.params as {id:string}
        if(deps.db.prepare('SELECT status FROM races WHERE id=?').pluck().get(id)==='uncertain')
          return send('race_apply_uncertain','Não foi possível confirmar a aplicação. Confira os arquivos na origem.')
        if(err instanceof Error && err.message.includes('alterações locais'))
          return send('race_local','Há alterações locais em arquivos da solução.')
        return send('race_apply_failed','Não foi possível aplicar. Confira a origem, a revisão e os terminais abertos.')
      }
      if(err instanceof GitError)return send('race_git','Não foi possível conferir a cópia pelo Git.')
      return reply.code(400).send(errorBody(err))
    })
    type Params = { id: string; lane: string }
    scope.get<{ Querystring: { before?: string } }>('/api/races', async (req) => races.list(req.query.before))
    scope.get<{Params:Params}>('/api/races/:id/application', req=>races.inspectApplication(req.params.id))
    scope.post<{Params:Params}>('/api/races/:id/application/resolve', req=>races.resolveApplication(req.params.id,req.body))
    scope.get<{ Params: Params }>('/api/races/:id/comparison', req => races.comparison(req.params.id))
    scope.get<{ Params: Params }>('/api/races/:id/report', async (req, reply) => {
      const report = await races.report(req.params.id)
      reply.header('Content-Disposition', 'attachment; filename="race-' + report.id + '.json"')
      return report
    })
    scope.get<{Params:{project:string};Querystring:{source?:string}}>('/api/races/prepare/:project',
      req=>races.prepare(Number(req.params.project),req.query.source))
    scope.post('/api/races', async (req, reply) => reply.code(201).send(await races.start(req.body)))
    scope.get<{ Params: Params }>('/api/races/:id', async (req) => races.get(req.params.id))
    scope.get<{ Params: Params }>('/api/races/:id/validation', async req =>
      (await races.validation(req.params.id)) ?? null)
    scope.post<{ Params: Params }>('/api/races/:id/repeat', req => races.repeat(req.params.id,req.body))
    scope.post<{ Params: Params }>('/api/races/:id/retry', req => races.retry(req.params.id,req.body))
    scope.post<{ Params: Params }>('/api/races/:id/validate', req => races.validateCurrent(req.params.id,req.body))
    scope.post<{ Params: Params }>('/api/races/:id/validation/cancel', async (req, reply) => {
      const body = req.body as {attempt?: string} | undefined
      await races.cancelValidation(req.params.id, body?.attempt)
      return reply.code(204).send()
    })
    scope.post<{ Params: Params }>('/api/races/:id/stop', async (req) => races.stop(req.params.id))
    type Removal = { Params: Params; Querystring: { stop?: string } }
    scope.post<Removal>('/api/races/:id/discard', (req) => races.discard(req.params.id, req.query.stop === 'true'))
    scope.delete<Removal>('/api/races/:id', async (req, reply) => {
      await races.remove(req.params.id, req.query.stop === 'true')
      return reply.code(204).send()
    })
    const lane = '/api/races/:id/lanes/:lane'
    scope.post<{ Params: Params }>(lane + '/stop', async (req) =>
      races.stop(req.params.id, Number(req.params.lane)),
    )
    scope.get<{ Params: Params }>(lane + '/messages', async req =>
      races.messages(req.params.id, Number(req.params.lane)),
    )
    scope.post<{ Params: Params }>(lane + '/interact', async req =>
      races.interact(req.params.id, Number(req.params.lane), req.body),
    )
    scope.post<{ Params: Params }>(lane + '/terminal', async req =>
      (req.body as { attachOnly?: boolean })?.attachOnly === true
        ? races.openShell(req.params.id, Number(req.params.lane), true)
        : races.startShell(req.params.id, Number(req.params.lane)),
    )
    scope.post<{ Params: Params }>(lane + '/close-terminal', async req =>
      races.endShell(req.params.id, Number(req.params.lane)),
    )
    scope.post<{ Params: Params }>(lane + '/refresh', async req =>
      races.refresh(req.params.id, Number(req.params.lane), (req.body as { digest?: string })?.digest),
    )
    scope.get<{ Params: Params; Querystring: { revision?: string } }>(lane + '/archive', async (req) =>
      races.archive(req.params.id, Number(req.params.lane), req.query.revision),
    )
    scope.get<{ Params: Params }>(lane + '/diff', async (req) =>
      races.preview(req.params.id, Number(req.params.lane)),
    )
    scope.post<{ Params: Params }>(lane + '/answer', async (req) =>
      races.answer(req.params.id, Number(req.params.lane), req.body),
    )
    scope.post<{ Params: Params }>(lane + '/choose', async (req) =>
      races.choose(req.params.id, Number(req.params.lane), (req.body as { digest?: unknown })?.digest,(req.body as {decision?:unknown})?.decision),
    )
  })
  return races
}
