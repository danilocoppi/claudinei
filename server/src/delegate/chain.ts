import { SCHEDULE_RUN_TEXTS, USAGE_LIMIT_FAIL_PREFIX } from '../../../shared/schedule-run.js'

/**
 * Política dos freios da delegação entre agentes: pura, sem I/O. Quem chama
 * (as rotas) levanta os dados no banco e aplica a decisão.
 */
export const CHAIN_MAX_DEPTH = 4
export const CHAIN_MAX_TASKS = 20
export const BREAKER_FAILURES = 3
export const BREAKER_WINDOW_MS = 30 * 60_000

// Falhas que não dizem nada sobre o alvo. Os textos de interrupção e de ocupado
// moram em claude/manager.ts, que importa o banco inteiro: repetidos aqui para a
// política seguir pura e sem ciclo de import.
const INTERRUPTED_TEXT = 'interrupted by the operator'
const BUSY_TEXT = 'target agent is busy'

export interface ChainParent { parentTaskId: number | null; rootTaskId: number; depth: number }

export type DispatchDecision =
  | { ok: true; chain: { parentTaskId: number | null; rootTaskId: number | null; depth: number } }
  | { ok: false; reason: 'ancestor' | 'depth' | 'cap' | 'breaker'; message: string }

/** Falha que conta para o corte: as causadas pelo operador, pelo limite de uso, pelo reinício ou por ocupação não contam. */
export function countsAsFailure(result: string | null): boolean {
  if (result == null) return true
  return !(
    result === INTERRUPTED_TEXT ||
    result === SCHEDULE_RUN_TEXTS.restart ||
    result.startsWith(USAGE_LIMIT_FAIL_PREFIX) ||
    result.startsWith(BUSY_TEXT)
  )
}

/** `updated_at` do SQLite vem em UTC como `YYYY-MM-DD HH:MM:SS`, sem fuso. */
function toMs(updatedAt: string): number {
  return Date.parse(updatedAt.includes('T') ? updatedAt : `${updatedAt.replace(' ', 'T')}Z`)
}

export function decideDispatch(input: {
  parent: ChainParent | null
  sibling: boolean
  targetProjectId: number
  targetName: string
  openAncestorOrigins: number[]
  tasksInRoot: number
  recent: Array<{ status: string; result: string | null; updatedAt: string }>
  now: number
}): DispatchDecision {
  const { parent, sibling, targetProjectId, targetName } = input
  const depth = parent ? (sibling ? parent.depth : parent.depth + 1) : 0

  if (parent && input.openAncestorOrigins.includes(targetProjectId)) {
    return { ok: false, reason: 'ancestor', message: `Refused: ${targetName} is still working on a task above you in this chain. Finish your part; your result reaches whoever asked you automatically.` }
  }
  if (depth > CHAIN_MAX_DEPTH) {
    return { ok: false, reason: 'depth', message: `Refused: this chain of tasks is already ${CHAIN_MAX_DEPTH} levels deep. Do the work yourself or report back what is missing.` }
  }
  if (parent && input.tasksInRoot >= CHAIN_MAX_TASKS) {
    return { ok: false, reason: 'cap', message: `Refused: this chain of tasks already created ${CHAIN_MAX_TASKS} tasks. Stop delegating and report back to whoever asked.` }
  }

  // Corte: as mais recentes que contam (da mais nova para a mais antiga) são todas
  // falhas, sem sucesso depois delas, e a mais nova ainda é recente.
  const counted = input.recent.filter((r) => r.status === 'completed' || countsAsFailure(r.result)).slice(0, BREAKER_FAILURES)
  if (
    counted.length === BREAKER_FAILURES &&
    counted.every((r) => r.status === 'failed') &&
    input.now - toMs(counted[0].updatedAt) < BREAKER_WINDOW_MS
  ) {
    return { ok: false, reason: 'breaker', message: `Refused: the last ${BREAKER_FAILURES} tasks sent from here to ${targetName} failed in the last 30 minutes. Do not retry; tell the operator what happened.` }
  }

  // Filha e irmã levam a mesma mãe e a mesma raiz; só a profundidade as distingue.
  return { ok: true, chain: { parentTaskId: parent ? parent.parentTaskId : null, rootTaskId: parent ? parent.rootTaskId : null, depth } }
}
