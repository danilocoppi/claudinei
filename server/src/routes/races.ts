import type { FastifyInstance } from 'fastify'
import { requireAdmin } from '../auth/guards.js'
import { errorBody } from '../user-error.js'
import { createRaces, type RaceDeps } from '../race/service.js'

export function registerRaces(app: FastifyInstance, deps: RaceDeps) {
  const races = createRaces(deps)
  app.addHook('onClose', () => races.close())
  app.register(async (scope) => {
    scope.addHook('preHandler', async (req, reply) => {
      if (!requireAdmin(req, reply)) return reply
      reply.header('Cache-Control', 'no-store')
    })
    scope.setErrorHandler((err, req, reply) => reply.code(400).send(errorBody(err)))
    type Params = { id: string; lane: string }
    scope.get<{ Querystring: { before?: string } }>('/api/races', async (req) => races.list(req.query.before))
    scope.get<{ Params: Params }>('/api/races/:id/report', async (req, reply) => {
      const report = await races.report(req.params.id)
      reply.header('Content-Disposition', 'attachment; filename="race-' + report.id + '.json"')
      return report
    })
    scope.post('/api/races', async (req, reply) => reply.code(201).send(await races.start(req.body)))
    scope.get<{ Params: Params }>('/api/races/:id', async (req) => races.get(req.params.id))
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
      races.choose(req.params.id, Number(req.params.lane), (req.body as { digest?: unknown })?.digest),
    )
  })
  return races
}
