import { isTabRequest, isTerminalTab, type TerminalTab } from '../../../shared/terminal-tabs.js'

export type TabResolution =
  | { status: 'found'; tab: TerminalTab }
  | { status: 'invalid' | 'forbidden' | 'not_found' | 'removed' | 'ambiguous'
    | 'project_conflict' | 'engine_conflict' | 'replaced' }

/**
 * Resolve uma fotografia do servidor, inclusive abas paradas e removidas.
 * A autorização vem do chamador, nunca do pedido. Uma pista ao vivo só
 * confirma o destino já resolvido, não desempata pedidos antigos.
 */
export function resolveTab(request: unknown, tabs: unknown, allowedProjectIds: readonly number[]): TabResolution {
  if (!isTabRequest(request)) return { status: 'invalid' }
  if (!Array.isArray(allowedProjectIds) || !allowedProjectIds.every(n => Number.isSafeInteger(n) && n > 0))
    return { status: 'forbidden' }
  const allowed = new Set(allowedProjectIds)
  if (!allowed.has(request.projectId)) return { status: 'forbidden' }
  if (!Array.isArray(tabs)) return { status: 'invalid' }

  const owners = new Map<string, TerminalTab>()
  const conflicts = new Set<TerminalTab>()
  const candidates: TerminalTab[] = []
  function claim(key: string, tab: TerminalTab) {
    const owner = owners.get(key)
    if (owner) {
      conflicts.add(owner)
      conflicts.add(tab)
    } else owners.set(key, tab)
  }

  for (const row of tabs) {
    if (!row || !allowed.has(Object.getOwnPropertyDescriptor(row, 'projectId')?.value)) continue
    const addressed = request.tabId !== undefined
      ? Object.getOwnPropertyDescriptor(row, 'tabId')?.value === request.tabId
      : row.projectId === request.projectId && Object.getOwnPropertyDescriptor(row, 'engine')?.value === request.engine
    if (!isTerminalTab(row)) {
      if (addressed) return { status: 'invalid' }
      continue
    }
    claim('tab:' + row.tabId, row)
    if (row.live) {
      claim('local:' + row.live.localId, row)
      if (row.live.engineSessionId !== null) claim('thread:' + row.engine + ':' + row.live.engineSessionId, row)
    }
    if (addressed && (request.tabId !== undefined || row.state !== 'removed')) candidates.push(row)
  }
  if (candidates.some(tab => conflicts.has(tab))) return { status: 'invalid' }
  if (candidates.length > 1) return { status: 'ambiguous' }
  const [match] = candidates
  if (!match) return { status: 'not_found' }
  if (match.projectId !== request.projectId) return { status: 'project_conflict' }
  if (match.engine !== request.engine) return { status: 'engine_conflict' }
  if (match.state === 'removed') return { status: 'removed' }
  const expected = request.live
  if (expected && (!match.live || match.live.localId !== expected.localId
    || (expected.engineSessionId !== null && match.live.engineSessionId !== expected.engineSessionId)
    || match.live.generation !== expected.generation)) return { status: 'replaced' }

  return { status: 'found', tab: match }
}
