import { resolveStored, tabsFor } from '../tabs/store.js'
import type { Db } from '../db.js'
import { parseTerminalMention, terminalMention } from '../../../shared/terminal-mentions.js'
import type { SessionManager } from '../claude/manager.js'
import type { Project } from '../projects.js'
import { hasEngine } from '../engine/index.js'
import { engineUses, isInstalled } from './offline.js'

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
  return { target, requested, tab:mention?.tab } as const
}

export function destinationError(manager: Pick<SessionManager, 'hasActiveSession'>, target: Project,
  requested: string | undefined, fromProjectId?: number, fromEngine?: string | null, differentTab=false) {
  if (!requested) return
  if (target.id === fromProjectId && !differentTab && (!fromEngine || requested === fromEngine)) {
    return 'choose another engine for the same project'
  }
  if (!target.engines.includes(requested) && !manager.hasActiveSession(target.id, requested)) {
    return 'engine is not configured for this project'
  }
}

/** Chamar apenas depois de filtrar projetos pelo acesso da conexão. */
export function resolveAgentTabs(db:Db, dest:Extract<ReturnType<typeof destination>,{target:Project}>,
  body:{fromTabId?:unknown;toTabId?:unknown}, source:Project|undefined, engine:string|null|undefined,
  deps: {manager: SessionManager; canTake?: (projectId:number, engine:string, tabId?:string) => boolean}) {
  const {target,requested,tab}=dest
  const unavailable={error:'invalid or removed tab',status:409} as const
  const id=body.toTabId === undefined ? tab?.tabId : body.toTabId
  if (typeof id!=='undefined' && typeof id!=='string' || tab?.tabId && id!==tab.tabId) return unavailable
  const all=tabsFor(db,target.id).filter(t=>t.state!=='removed' && (!requested || requested===t.engine))
  if ((tab || id !== undefined) && !requested) return unavailable
  if (body.fromTabId!==undefined && (!source || !engine || typeof body.fromTabId!=='string')) return unavailable

  // Resolver a origem antes de escolher e fixar o destino. Se ela ficar livre
  // primeiro, nem a fila nem a retomada poderão entregar o pedido de volta.
  const implicitSelf = !requested && target.id === source?.id
  const noPeer = { error:'no other engine or tab available in this project', status:400 } as const
  if (implicitSelf && !engine) return noPeer
  try {
    const fromTabId = source && engine ? resolveStored(db,source.id,engine,body.fromTabId as string|undefined)?.tabId : undefined
    // A sugestão também precisa excluir a origem, que costuma ser a mais recente.
    const available = implicitSelf ? engineUses(db, target.id, id => isInstalled(id) &&
      (all.length ? all.some(t => t.engine === id && t.tabId !== fromTabId) : id !== engine)) : undefined
    const peers = available?.engines.map(e => e.id) ?? []
    const matches = all.filter(t => implicitSelf
      ? t.tabId !== fromTabId && peers.includes(t.engine)
      : id !== undefined ? id === t.tabId : !tab || t.name.toLowerCase() === tab.name.toLowerCase())
    if ((tab || id !== undefined) && !matches.length) return unavailable
    if (matches.length > 1 && (requested || new Set(matches.map(t=>t.engine)).size !== matches.length)) {
      const choices = matches.map(t=>terminalMention(target.name,t.engine,target.id,t))
      return {error:'ambiguous tab, choose '+choices.join(', '),status:409} as const
    }
    let selected = requested
    if (available) {
      if (!available.suggested) return noPeer
      const free = deps.manager.freeTaskTargets(target.id).find(s =>
        (fromTabId ? s.tabId !== fromTabId : s.engine !== engine) && peers.includes(s.engine) && (deps.canTake?.(target.id,s.engine,s.extra ? s.tabId : undefined) ?? true))
      selected = free?.engine ?? peers.find(e =>
        deps.manager.hasActiveSession(target.id,e,matches.find(t=>t.engine===e)?.tabId)) ?? available.suggested
    }
    const requestedTabId = selected ? resolveStored(db,target.id,selected,matches.find(t=>t.engine===selected)?.tabId)?.tabId : undefined
    return {fromTabId,requestedTabId,requested:selected,implicitSelf,
      differentTab:!!fromTabId && !!requestedTabId && fromTabId!==requestedTabId}
  } catch {return unavailable}
}
