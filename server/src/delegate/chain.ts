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
export const INTERRUPTED_TEXT = 'interrupted by the operator'
const BUSY_TEXT = 'target agent is busy'
/** Pedido que o operador cancelou antes da entrega (tasks.cancelQueued). */
export const CANCELLED_TEXT = 'cancelled by the operator'

/**
 * De onde a nova tarefa nasce. Cada modo carrega a própria tarefa de referência,
 * então não há campo que mude de sentido conforme o modo:
 * - `root`: cadeia nova (operador, ou agente sem tarefa em andamento).
 * - `child`: o agente delega durante a tarefa `mother`; a nova é filha dela.
 * - `sibling`: turno acordado pelo resultado da tarefa `woken`; a nova é irmã dela
 *   (mesma mãe, mesma raiz, mesmo nível).
 */
export type ChainFrom =
  | { kind: 'root' }
  | { kind: 'child'; mother: { id: number; rootTaskId: number; depth: number } }
  | { kind: 'sibling'; woken: { id: number; parentTaskId: number | null; rootTaskId: number; depth: number } }

/**
 * Tarefa de onde o chamador deve subir a cadeia (`tasks.openAncestorOrigins`) e
 * passar o resultado em `openAncestorOrigins`: a mãe (filha) ou a mãe da tarefa
 * do aviso (irmã). `null` = não há ancestral a consultar.
 */
export function ancestorWalkStart(from: ChainFrom): number | null {
  if (from.kind === 'child') return from.mother.id
  if (from.kind === 'sibling') return from.woken.parentTaskId
  return null
}

export type DispatchDecision =
  | { ok: true; chain: { parentTaskId: number | null; rootTaskId: number | null; depth: number } }
  | { ok: false; reason: 'ancestor' | 'depth' | 'cap' | 'breaker'; message: string }

/** Falha que conta para o corte: as causadas pelo operador, pelo limite de uso, pelo reinício ou por ocupação não contam. */
export function countsAsFailure(result: string | null): boolean {
  if (result == null) return true
  return !(
    result === INTERRUPTED_TEXT ||
    result === CANCELLED_TEXT ||
    result === SCHEDULE_RUN_TEXTS.restart ||
    result.startsWith(USAGE_LIMIT_FAIL_PREFIX) ||
    result.startsWith(BUSY_TEXT)
  )
}

/** `updated_at` do SQLite vem em UTC como `YYYY-MM-DD HH:MM:SS`, sem fuso. */
function toMs(updatedAt: string): number {
  return Date.parse(updatedAt.includes('T') ? updatedAt : `${updatedAt.replace(' ', 'T')}Z`)
}

export function ancestorRefusal(targetName: string) {
  return { ok: false, reason: 'ancestor', message: `Refused: ${targetName} is still working on a task above you in this chain. Finish your part; your result reaches whoever asked you automatically.` } as const
}

/** `openAncestorOrigins` = `tasks.openAncestorOrigins(ancestorWalkStart(from))` (vazio quando for null). */
export function decideDispatch(input: {
  from: ChainFrom
  targetProjectId: number
  targetName: string
  openAncestorOrigins: number[]
  tasksInRoot: number
  recent: Array<{ status: string; result: string | null; updatedAt: string }>
  now: number
}): DispatchDecision {
  const { from, targetProjectId, targetName } = input
  const inChain = from.kind !== 'root'
  const depth = from.kind === 'child' ? from.mother.depth + 1 : from.kind === 'sibling' ? from.woken.depth : 0

  if (inChain && input.openAncestorOrigins.includes(targetProjectId)) {
    return ancestorRefusal(targetName)
  }
  if (depth > CHAIN_MAX_DEPTH) {
    return { ok: false, reason: 'depth', message: `Refused: this chain of tasks is already ${CHAIN_MAX_DEPTH} levels deep. Do the work yourself or report back what is missing.` }
  }
  if (inChain && input.tasksInRoot >= CHAIN_MAX_TASKS) {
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

  if (from.kind === 'child') return { ok: true, chain: { parentTaskId: from.mother.id, rootTaskId: from.mother.rootTaskId, depth } }
  if (from.kind === 'sibling') return { ok: true, chain: { parentTaskId: from.woken.parentTaskId, rootTaskId: from.woken.rootTaskId, depth } }
  return { ok: true, chain: { parentTaskId: null, rootTaskId: null, depth } }
}

/**
 * Perguntas em cadeia (ask_agent): contador próprio, separado do das tarefas.
 * O terminal que responde a uma pergunta de nível N, enquanto o turno dela
 * dura, faz perguntas de nível N+1; a primeira pergunta tem nível 1.
 */
export const ASK_MAX_DEPTH = 4

export type AskDecision =
  | { ok: true; level: number }
  | { ok: false; reason: 'depth'; message: string }

/** `askerLevel`: o nível da pergunta que o terminal que pergunta está respondendo (ausente = nenhuma). */
export function decideAsk(askerLevel: number | undefined): AskDecision {
  const level = (askerLevel ?? 0) + 1
  if (level > ASK_MAX_DEPTH) {
    return { ok: false, reason: 'depth', message: `Refused: this chain of questions is already ${ASK_MAX_DEPTH} levels deep. Answer with what you know or use dispatch_task.` }
  }
  return { ok: true, level }
}
