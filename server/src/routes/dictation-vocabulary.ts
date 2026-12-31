import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { canAccessProject } from '../auth/guards.js'
import { createUsersService } from '../auth/users.js'
import { createVocabularyStore } from '../dictation-vocabulary.js'
import type { Db } from '../db.js'

export function registerVocabularyRoutes(app: FastifyInstance, db: Db) {
  const store = createVocabularyStore(db)
  // A rota de voz pareada usa a mesma leitura depois de validar o grant.
  app.decorate('readDictationVocabulary', store.read)
  const users = createUsersService(db)
  const handle = async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'private, no-store')
    const { id } = req.params as { id?: string }
    const projectId = id === undefined ? null : Number(id)
    if (id !== undefined && (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(projectId))) {
      return reply.code(400).send({ error: 'invalid_project' })
    }
    const user = req.authUser
    if (user?.kind === 'service') return reply.code(403).send({ error: 'service_token_scope' })
    const userId = user?.id ?? 0
    const scope = { userId, projectId }
    const denied = () => reply.code(403).send({
      error: req.accessAllowed && !req.accessAllowed() ? 'access_hours_restricted' : 'forbidden_project',
    })

    // Os vínculos em authUser podem mudar enquanto o corpo chega ou a
    // transação espera pelo banco. Conferir também a sessão e o horário.
    function allowed() {
      if (req.accessAllowed && !req.accessAllowed()) return false
      if (!user && users.count() > 0) return false
      if (user) {
        const current = users.get(userId)
        if (!current || (!req.accessAllowed && !users.access(userId).allowed)) return false
        if (projectId !== null && !canAccessProject({ kind: 'user', ...current }, projectId)) return false
      }
      return projectId === null || !!db.prepare('SELECT 1 FROM projects WHERE id=?').get(projectId)
    }

    if (!allowed()) return denied()
    if (req.method !== 'PUT') return store.read(scope)

    // A origem da edição é uma pré-condição, nunca a fonte da identidade.
    const body = (req.body ?? {}) as Record<string, unknown>
    if (body.userId !== userId || body.projectId !== projectId) return denied()
    const result = store.save(scope, body.revision, body.entries, allowed)
    if ('error' in result) {
      if (result.error === 'forbidden') return denied()
      return reply.code(result.error === 'unavailable' ? 503 : 400).send({ error: 'vocabulary_' + result.error })
    }
    return reply.code(result.status === 'conflict' ? 409 : 200).send(result)
  }

  for (const path of ['/api/dictation/vocabulary', '/api/projects/:id/dictation/vocabulary']) {
    app.get(path, handle)
    // 100 × 2 × 80 unidades UTF-16, até seis bytes cada no JSON escapado, mais os campos.
    app.put(path, { bodyLimit: 128 * 1024 }, handle)
  }
}
