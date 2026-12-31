// Guards de RBAC. authUser === undefined significa "auth desativada" (modo
// pré-setup em loopback, ou app de teste sem deps.auth) — libera, porque nesse
// modo o hook global já barrou qualquer origem não-loopback.
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { OperatorMark } from '../operator-marks.js'
import type { Db } from '../db.js'
import type { AuthUser } from './plugin.js'
import type { TerminalStateDto } from '../restart/terminal-state.js'

export function markFor<T extends OperatorMark | undefined | null>(user: AuthUser | undefined, mark: T): T {
  if (!mark?.delegatedProjectId || canAccessProject(user, mark.delegatedProjectId)) return mark
  const safe = { ...mark }
  delete safe.delegatedProjectId
  delete safe.delegatedEngine
  delete safe.delegatedTabId
  return safe
}

/** O acesso à origem revela o próprio pedido, não o diagnóstico do destino. */
export function terminalStateFor(user: AuthUser | undefined, state: TerminalStateDto, db?: Db): TerminalStateDto {
  if (user?.kind !== 'user' || user.isAdmin) return state
  // O DTO antigo não traz o projeto do resultado. Consulte só ids, sem ler o texto.
  let visible = state
  if (state.taskResults?.length) {
    const ids = JSON.stringify(state.taskResults.map(t => t.id))
    const rows = db?.prepare('SELECT id, to_project_id FROM tasks WHERE id IN (SELECT value FROM json_each(?))')
      .all(ids) as { id: number; to_project_id: number }[] | undefined
    const allowed = new Set(rows?.filter(r => canAccessProject(user,r.to_project_id)).map(r => r.id))
    const taskResults = state.taskResults.map(t => allowed.has(t.id) ? t : { id:t.id, restricted:true as const })
    if (taskResults.some(t => t.restricted)) visible = { ...state, taskResults }
  }
  if (!state.wakeRequests?.some((card) => card.projectId != null && !canAccessProject(user, card.projectId))) return visible
  return {
    ...visible,
    wakeRequests: state.wakeRequests.map((card) => {
      if (card.projectId == null || canAccessProject(user, card.projectId)) return card
      const { requests } = card
      return { requests, restricted: true, engines: [], suggested: null, error: null, otherRequests: 0 }
    }),
  }
}

export function canAccessProject(user: AuthUser | undefined, projectId: number): boolean {
  if (!user) return true
  if (user.kind === 'service') return true
  return user.isAdmin || user.projectIds.includes(projectId)
}

export function requireAdmin(req: FastifyRequest, reply: FastifyReply): boolean {
  const u = req.authUser
  if (!u || (u.kind === 'user' && u.isAdmin)) return true
  reply.code(403).send({ error: 'admin_only' })
  return false
}

export function requireProjectAccess(req: FastifyRequest, reply: FastifyReply, projectId: number): boolean {
  if (canAccessProject(req.authUser, projectId)) return true
  reply.code(403).send({ error: 'forbidden_project' })
  return false
}
