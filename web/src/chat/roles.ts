import { isBackgroundOnly } from '../../../shared/background-tasks'
import { isShowPageName } from '../../../shared/visual-pages'
import { parseStamp } from '../coldCache'
import { isTime, STAMP_STEP_MS } from './times'
import type { ChatItem, SessionInfo } from '../types'

export type ChatRole = 'operator' | 'intervention' | 'failure' | 'background' | 'step' | 'final' | 'visible'
export interface ClassifiedItem {
  item: ChatItem
  index: number
  role: ChatRole
  /** Identidade só dentro desta lista contígua. Não é o turnId do desfazer. */
  turn: number
}
type Source = Pick<SessionInfo, 'status' | 'backgroundOnly' |
  'backgroundTasks' | 'turnEndedAt' | 'pendingQuestion' | 'pendingPermissions'>

const phases = new Set(['pending', 'started', 'running', 'in_progress', 'progress', 'updated', 'completed'])
const failures = new Set(['failed', 'error', 'killed', 'stopped', 'cancelled', 'canceled'])
const interventions = new Set(['blocked', 'denied', 'rejected', 'refused', 'permission', 'question', 'interrupted'])
const decisions = new Set(['AskUserQuestion', 'ExitPlanMode', 'request_user_input', 'request_permission'])
const child = (it: ChatItem) => !!(it.fromSubagent || it.parentId)

function operatorText(it: Extract<ChatItem, { kind: 'user_text' }>) {
  return !it.interruption && !child(it) && !it.fromEngine && !it.compactSummary && !it.instruction
}

function roleOf(it: ChatItem, pending: Set<string>): ChatRole {
  switch (it.kind) {
    case 'user_text':
      if (it.interruption) return 'intervention'
      if (!operatorText(it)) return 'visible'
      return it.midTurn || it.duringTurn ? 'intervention' : 'operator'
    case 'assistant_text':
      return it.isApiError ? 'failure' : child(it) ? 'visible' : 'step'
    case 'thinking': return 'step'
    case 'tool_call':
      if (decisions.has(it.name) || pending.has(it.id)) return 'intervention'
      // A falha de uma ferramenta é um passo: o cabeçalho do grupo conta quantas foram.
      if (!it.id || isShowPageName(it.name)) return 'visible'
      return 'step'
    case 'command_output': return it.isError ? 'failure' : 'visible'
    case 'claudinei_message':
      return it.reason === 'task_result' && it.tasks.some(t => t.status === 'failed') ? 'failure' : 'visible'
    case 'system_note':
      for (const state of [it.status, it.event]) {
        if (!state) continue
        if (failures.has(state)) return 'failure'
        if (interventions.has(state)) return 'intervention'
      }
      if (!it.taskId || (it.fromSubagent && !it.parentId)) return 'visible'
      const phase = it.status ?? it.event
      return phase && phases.has(phase) ? 'background' : 'visible'
    default: return 'visible'
  }
}

export function startsTurn(it: ChatItem, prev?: ChatItem) {
  if (it.midTurn || it.duringTurn || child(it)) return false
  switch (it.kind) {
    case 'user_text': return operatorText(it)
    case 'scheduled_message': case 'task_message': return true
    case 'claudinei_message': return it.reason !== 'files_reverted' && it.reason !== 'conversation_rewound'
    // Uma entrega pode trazer vários avisos juntos. Fora do turno, o
    // primeiro deles volta a chamar o agente. queued_command não reabre.
    case 'system_note': return prev?.kind !== 'system_note' || prev.midTurn || prev.duringTurn || child(prev)
    default: return false
  }
}

/** Só as entradas depois da antiga cauda podem encerrar o turno em tela.
 * Uma página acrescentada no topo não é um novo turno do operador. */
export function nextTurnStarted(before: ChatItem[], items: ChatItem[]): boolean {
  if (!before.length || items.length <= before.length) return false
  const tail = before[before.length - 1]
  for (let i = items.length - 1; i >= before.length; i--) {
    if (items[i] === tail || (tail.key && items[i].key === tail.key)) return false
    if (startsTurn(items[i], items[i - 1])) return true
  }
  return false
}

/** O processo pode estar ocupado antes de chegar o próximo pedido. Só
 * trabalho do agente principal data a cauda, não a hora de um comando
 * local, da saída dele, ou de um filho. Sem evidência, manter à vista. */
export function tailClosed(source: Source, items: readonly ChatItem[]): boolean {
  if (source.pendingQuestion || source.pendingPermissions?.length) return false
  if (source.status !== 'working') return source.status !== 'in_terminal'
  if (isBackgroundOnly(source)) return true
  const until = parseStamp(source.turnEndedAt ?? '') + STAMP_STEP_MS
  if (!Number.isFinite(until)) return false
  let dated = false
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (startsTurn(item, items[i - 1])) break
    if (child(item) || (item.kind !== 'assistant_text' && item.kind !== 'thinking' && item.kind !== 'tool_call')) continue
    if (!isTime(item.at) || item.at > until) return false
    dated = true
  }
  return dated
}

/**
 * Uma sessão e uma faixa contínua por chamada. Não inspeciona o texto.
 * A última fala principal de um turno fechado continua à vista inclusive
 * quando há falha ou interrupção. “final” não é indicação de sucesso.
 */
export function classifyChat(items: readonly ChatItem[], source: Source, closed = tailClosed(source, items)): ClassifiedItem[] {
  const rows: ClassifiedItem[] = []
  const pending = new Set(source.pendingPermissions?.map(p => p.toolUseId))
  if (source.pendingQuestion) pending.add(source.pendingQuestion.toolUseId)
  let turn = -1
  let last = -1
  let guidance = false
  function close() {
    if (last >= 0) rows[last].role = 'final'
    last = -1
    guidance = false
  }
  items.forEach((item, index) => {
    let role = roleOf(item, pending)
    if (startsTurn(item, items[index - 1])) {
      close()
      turn = index
    }
    if (role === 'intervention') guidance = true
    if (item.kind === 'assistant_text' && role === 'step') {
      if (guidance) role = 'visible'
      guidance = false
      last = index
    }
    rows.push({ item, index, role, turn })
  })
  if (closed) close()
  return rows
}
