import { isBackgroundAgent, type BackgroundTask } from '../../shared/background-tasks'
import {
  action,
  brief,
  emptyProgress,
  recordAction,
  toolStep,
  type AgentProgress,
} from '../../shared/subagent-progress'
import type { ChatItem } from './types'
import { backgroundObservation, executionRegistry, hermesObservation, nativeObservation,
  type HermesTask, type ParentExecution, type ObservationStamp, type Signal } from '../../shared/execution-observations'

/** Para o detalhe de F1b. O chamador fornece só as tarefas cujo vínculo com
 * esta execução já foi conferido. A ausência no snapshot não encerra ninguém. */
export function observedWork(parent:ParentExecution,stamp:ObservationStamp,source:{
  reports?:readonly AgentProgress[]
  background?:readonly BackgroundTask[]
  hermes?:readonly {task:HermesTask; attempt:number|null}[]
}, earlier:readonly Signal[] = []) {
  return executionRegistry([
    ...earlier,
    ...(source.reports??[]).map(p=>nativeObservation(parent,p,stamp)),
    ...(source.background??[]).filter(t=>!t.ambient).map(t=>backgroundObservation(parent,t,stamp)),
    ...(source.hermes??[]).map(({task,attempt})=>hermesObservation(parent,task,attempt,stamp)),
  ])
}

const SUBAGENT_TOOLS = new Set(['Agent', 'Task'])

export interface RunningSubagent {
  id: string
  stopId?: string
  description: string
  type: string
  prompt: string
  activity: ChatItem[]
  report: AgentProgress
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

// Fallback for older servers and the interval before a live snapshot arrives.
// Ignore thinking, raw output and the prompt. Count only confirmed plan changes.
function fromChat(s: RunningSubagent) {
  const p = s.report
  for (const it of s.activity) {
    if (it.kind === 'assistant_text' && !it.isApiError) p.summary = brief(it.text)
    if (it.kind !== 'tool_call') continue
    const state = it.isError ? 'failed' : it.result === undefined ? 'started' : 'finished'
    if (state === 'finished') toolStep(it.name, it.input, it.result)?.(p)
    recordAction(p, action(it.id, it.name, it.input, state))
  }
}

/** Tool calls, task snapshots and native progress use different identifiers.
 * Join only by explicit identifiers, never by a potentially repeated label. */
export function runningSubagents(
  items: ChatItem[],
  tasks: BackgroundTask[] = [],
  reports: AgentProgress[] = [],
): RunningSubagent[] {
  const running = new Map<string, RunningSubagent>()
  const byTask = new Map(reports.map((p) => [p.taskId || p.id, p]))
  const byCall = new Map(reports.map((p) => [p.id, p]))
  for (const it of items) {
    if (it.kind !== 'tool_call' || !SUBAGENT_TOOLS.has(it.name) || it.result !== undefined) continue
    const input = (it.input ?? {}) as Record<string, unknown>
    running.set(it.id, {
      id: it.id,
      description: str(input.description),
      type: str(input.subagent_type),
      prompt: str(input.prompt),
      activity: [],
      report: byCall.get(it.id) ?? emptyProgress(it.id),
    })
  }
  for (const task of tasks) {
    if (task.ambient || !isBackgroundAgent(task)) continue
    const p = byTask.get(task.id)
    const id = p?.id ?? task.toolUseId ?? task.id
    const prev = running.get(id)
    running.set(id, {
      id,
      stopId: task.id,
      description: task.description || prev?.description || p?.description || '',
      type: task.type || prev?.type || p?.type || '',
      prompt: task.prompt || prev?.prompt || '',
      activity: [],
      report: p ?? prev?.report ?? emptyProgress(id),
    })
  }
  // A reconnect may have no matching tool call on the loaded page. Codex
  // children have no Claude task_id and cannot be stopped with stop_task.
  for (const p of reports) {
    if (!running.has(p.id) && (p.engine === 'codex' || (p.taskId && p.description))) {
      running.set(p.id, {
        id: p.id,
        description: p.description || '',
        type: p.type || '',
        prompt: '',
        activity: [],
        report: p,
      })
    }
  }
  if (!running.size) return []
  if ([...running.keys()].every((id) => byCall.has(id))) return [...running.values()]
  for (const it of items) {
    if (!it.parentId) continue
    const s = running.get(byTask.get(it.parentId)?.id ?? it.parentId)
    if (s && !byCall.has(s.id)) s.activity.push(it)
  }
  for (const s of running.values()) if (s.activity.length) fromChat(s)
  return [...running.values()]
}
