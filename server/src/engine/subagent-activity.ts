import type { AgentProgress, AgentAction } from '../../../shared/subagent-progress.js'

// O relatório pode trocar de id ao descobrir a chamada do Claude. A janela
// acompanha o objeto e termina com ele, sem estado extra no protocolo.
const published = new WeakMap<AgentProgress, number>()

/** Sempre atualiza o instantâneo. Só limita o aviso quando nada mais mudou. */
export function recordActivity(report: AgentProgress, changed: boolean): boolean {
  const now = Date.now()
  report.lastActivityAt = now
  const last = published.get(report)
  if (!changed && last !== undefined && now >= last && now - last < 30_000) return false
  published.set(report, now)
  return true
}

// O argumento original nunca é serializável junto com a ação. Só uma operação
// estruturada do provedor pode fornecer o caminho, nunca uma descrição livre.
export const fileOfAction = new WeakMap<AgentAction, {kind:'read'|'changed'; path:string}>()
export function withFile(a:AgentAction, path:unknown, kind:'read'|'changed') {
  if (typeof path==='string' && path && path.length<=4096) fileOfAction.set(a,{kind,path})
  return a
}
