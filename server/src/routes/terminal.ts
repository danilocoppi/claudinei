import { checkSession, ConversationActive, conflictDetail } from '../tabs/store.js'
import type { Db } from '../db.js'
import type { FastifyInstance } from 'fastify'
import type { SessionManager } from '../claude/manager.js'
import type { TerminalManager } from '../terminal/manager.js'
import { canAccessProject, requireProjectAccess } from '../auth/guards.js'
import { watchSocketAccess } from '../auth/socket-access.js'
import { errorBody, fail } from '../user-error.js'
import { originAllowed } from '../auth/origin.js'

export interface TerminalRouteDeps {
  db?: Db
  manager: Pick<SessionManager, 'openInTerminal' | 'get'>
  terminalManager: Pick<TerminalManager, 'close' | 'closeAndWait' | 'attach' | 'detach' | 'write' | 'resize' | 'refreshToken'>
}

export function registerTerminalRoutes(app: FastifyInstance, deps: TerminalRouteDeps): void {
  app.post('/api/sessions/:localId/terminal', async (req, reply) => {
    const { localId } = req.params as { localId: string }
    const info = deps.manager.get(localId)
    if (!info) return reply.code(404).send(fail('session_not_found', 'sessão não existe'))
    if (!requireProjectAccess(req, reply, info.projectId)) return
    try { if (deps.db) checkSession(deps.db,info,{...(req.query as object),...(req.body as object)}) }
    catch (err) { return reply.code(409).send(errorBody(err)) }
    // Reconexão idempotente: se já existe um PTY vivo para esta sessão, apenas
    // emite um token novo — não reinicia o processo nem re-transiciona o estado.
    const existing = deps.terminalManager.refreshToken(localId)
    if (existing) return reply.send({ ...(info.tabId && {tabId:info.tabId,generation:info.generation}), token: existing, wsUrl: `/ws/terminal/${localId}` })
    try {
      const info = await deps.manager.openInTerminal(localId)
      return reply.send({ ...(info.tabId && {tabId:info.tabId,generation:info.generation}), token: info.token, wsUrl: `/ws/terminal/${localId}` })
    } catch (err) {
      if (err instanceof ConversationActive) return reply.code(409).send(conflictDetail(err.owner,id=>canAccessProject(req.authUser,id)))
      return reply.code(400).send(errorBody(err))
    }
  })

  app.delete('/api/sessions/:localId/terminal', async (req, reply) => {
    const { localId } = req.params as { localId: string }
    const info = deps.manager.get(localId)
    if (!info) return reply.code(404).send(fail('session_not_found', 'sessão não existe'))
    if (!requireProjectAccess(req, reply, info.projectId)) return
    try { if (deps.db) checkSession(deps.db,info,{...(req.query as object),...(req.body as object)}) }
    catch (err) { return reply.code(409).send(errorBody(err)) }
    // espera o exit REAL do PTY (status persistido) — um revive logo em seguida
    // não pode esbarrar na sessão ainda marcada como in_terminal
    await deps.terminalManager.closeAndWait(localId)
    return reply.code(204).send()
  })

  app.get('/ws/terminal/:localId', { websocket: true }, (socket, req) => {
    const { localId } = req.params as { localId: string }
    const token = (req.query as { token?: string }).token ?? ''
    const user = req.authUser
    if (localId.startsWith('race-') && user && (user.kind !== 'user' || !user.isAdmin)) {
      socket.close(1008, 'admin_only')
      return
    }
    if (!originAllowed(req)) { socket.close(1008, 'origin'); return }
    const access = watchSocketAccess(socket, req)
    if (!access.allowed()) return
    if (!deps.terminalManager.attach(localId, access, token)) {
      socket.close(1008, 'token')
      return
    }
    socket.on('message', (data: Buffer, isBinary: boolean) => {
      if (!access.allowed()) return
      if (isBinary) {
        deps.terminalManager.write(localId, data.toString('utf8'), access)
      } else {
        try {
          const m = JSON.parse(data.toString('utf8'))
          if (m?.type === 'resize' && Number.isInteger(m.cols) && Number.isInteger(m.rows)) {
            deps.terminalManager.resize(localId, m.cols, m.rows, access)
          }
        } catch { /* frame de controle inválido: ignora */ }
      }
    })
    socket.on('close', () => deps.terminalManager.detach(localId, access))
  })
}
