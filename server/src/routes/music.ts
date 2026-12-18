import { PassThrough } from 'node:stream'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { isTrustedLocal } from '../auth/plugin.js'
import { musicAvailable, startMusicGuard } from '../speech/music.js'

function allowed(req: FastifyRequest) {
  return isTrustedLocal(req) && req.authUser?.kind === 'user' && req.authUser.isAdmin
}

/** Apenas um ditado controla o volume. Abortar o fetch restaura a música,
 * inclusive quando a página fecha. Sem parâmetros de programa ou de volume. */
export function registerMusicRoutes(app: FastifyInstance, available = musicAvailable, start = startMusicGuard) {
  let current: ReturnType<typeof start> | undefined
  app.get('/api/speech/music', async req => ({ available: allowed(req) && await available() }))
  app.post('/api/speech/music', async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send({ error: 'local_admin_only' })
    if (!await available()) return reply.code(503).send({ error: 'music_unavailable' })
    if (current || reply.raw.destroyed) return reply.code(409).send({ error: 'music_busy' })
    const guard = current = start()
    const stream = new PassThrough()
    reply.raw.once('close', guard.stop)
    void guard.closed.then(() => {
      current = undefined
      stream.end()
    })
    stream.write('1')
    return reply.header('Cache-Control', 'no-store').type('text/plain').send(stream)
  })
  app.addHook('preClose', async () => {
    current?.stop()
    await current?.closed
  })
}
