import { parseTerminalMention } from '../../../shared/terminal-mentions.js'
import type { SessionManager } from '../claude/manager.js'
import type { Project } from '../projects.js'
import { hasEngine } from '../engine/index.js'

/** O Hermes pode receber os campos separados ou a referência inteira copiada do chat. */
export function destination(projects: Project[], name: string, engine: unknown) {
  const mention = parseTerminalMention(name)
  const key = (mention?.name ?? name).toLowerCase()
  const matches = projects.filter(p => p.name.toLowerCase() === key && (mention?.id == null || p.id === mention.id))
  if (matches.length > 1) return { error: 'ambiguous project name, use the reference from list_projects', status: 400 } as const
  const [target] = matches
  if (!target) return { error: `project "${name}" does not exist`, status: 404 } as const
  const requested = engine === undefined ? mention?.engine : engine
  if (requested !== undefined && (typeof requested !== 'string' || !hasEngine(requested) ||
      (mention?.engine && mention.engine !== requested))) {
    return { error: 'invalid or conflicting destination engine', status: 400 } as const
  }
  return { target, requested } as const
}

export function destinationError(manager: Pick<SessionManager, 'hasActiveSession'>, target: Project,
  requested: string | undefined, fromProjectId?: number, fromEngine?: string | null) {
  if (!requested) return
  if (target.id === fromProjectId && (!fromEngine || requested === fromEngine)) {
    return 'choose another engine for the same project'
  }
  if (!target.engines.includes(requested) && !manager.hasActiveSession(target.id, requested)) {
    return 'engine is not configured for this project'
  }
}
