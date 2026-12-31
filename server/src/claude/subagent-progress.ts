import {
  action,
  brief,
  emptyProgress,
  recordAction,
  toolStep,
  type AgentProgress,
} from '../../../shared/subagent-progress.js'
import { isBackgroundAgent, type BackgroundTask } from '../../../shared/background-tasks.js'
import { recordActivity, withFile } from '../engine/subagent-activity.js'
import type { ClaudeEvent } from './events.js'

type Pending = { agent: AgentProgress; name: string; input: unknown }
type TaskEvent = {
  task_id?: string
  run_id?: string
  status?: string
  is_backgrounded?: boolean
  tool_use_id?: string
  ambient?: boolean
  task_type?: string
  waiting_for?: 'operator'|'tool'|null
  subagent_type?: string
  description?: string
  summary?: string
  last_tool_name?: string
  usage?: { tool_uses?: number }
  patch?: { status?: string; description?: string }
}

// The tool_use_id is the parent of the message stream, whereas stop_task and
// background_tasks_changed use task_id. A background dispatch gets its result
// immediately. Only a terminal task event or removal from the snapshot ends it.
export class SubagentTracker {
  private agents = new Map<string, AgentProgress>()
  // O primeiro sinal de um filho pode ser a própria mensagem assistant.
  // Distinguir esse caso de entregas atrasadas após o encerramento.
  private finished = new Set<string>()
  private closedRuns = new Set<string>()
  private runKey(task:string,run:string) { return JSON.stringify([task,run]) }

  /** Um run_id é opaco. Só um início explícito pode substituir uma execução.
   * Antes de atualizar também a lista de processos, excluir avisos antigos. */
  stale(subtype:string,event:unknown) {
    const raw = event as TaskEvent
    if (!raw?.task_id || !['task_started','task_progress','task_notification','task_updated','background_tasks_changed'].includes(subtype))
      return false
    const task = raw.task_id
    const call = raw.tool_use_id
    const p = this.find(task) ?? this.find(call)
    if (raw.run_id && this.closedRuns.has(this.runKey(task,raw.run_id))) return true
    if (subtype==='task_started') return false
    if (subtype==='background_tasks_changed' && ((raw.run_id && !p) || (p && !raw.run_id))) return false
    if (raw.run_id && p?.runId && raw.run_id!==p.runId) return true
    if (call && this.finished.has(call)) return true
    if (!p && this.finished.has(task))
      return true
    return false
  }
  closeRun(task:string,run:string) {
    this.closedRuns.add(this.runKey(task,run))
    if (this.closedRuns.size>512) this.closedRuns.delete(this.closedRuns.values().next().value!)
  }
  private pending = new Map<string, Pending>()
  private background = new Set<string>()

  get snapshot() {
    return [...this.agents.values()]
  }

  clear() {
    this.finished.clear()
    this.closedRuns.clear()
    this.agents.clear()
    this.pending.clear()
    this.background.clear()
  }

  private find(id?: string) {
    if (!id) return
    const direct = this.agents.get(id)
    if (direct) return direct
    for (const p of this.agents.values()) if (p.taskId === id) return p
  }

  private remove(p: AgentProgress) {
    this.agents.delete(p.id)
    if (p.runId && p.taskId) this.closeRun(p.taskId,p.runId)
    this.finished.add(p.id)
    if (p.taskId) this.finished.add(p.taskId)
    while (this.finished.size > 256) this.finished.delete(this.finished.values().next().value!)
    for (const [id, call] of this.pending) if (call.agent === p) this.pending.delete(id)
  }

  finishTask(id: string) {
    this.background.delete(id)
    const p = this.find(id)
    if (p) this.remove(p)
    return !!p
  }

  private ensure(id: string, taskId?: string) {
    let p = this.find(id) ?? this.find(taskId)
    if (!p) {
      if (this.agents.size >= 64) this.remove(this.agents.values().next().value!)
      this.finished.delete(id)
      if (taskId) this.finished.delete(taskId)
      p = emptyProgress(id)
      this.agents.set(id, p)
    }
    if (taskId) p.taskId = taskId
    return p
  }

  observe(evt: ClaudeEvent, tasks: readonly BackgroundTask[]): boolean {
    if (evt.kind === 'system') {
      if (
        evt.subtype === 'background_tasks_changed' &&
        Array.isArray((evt.raw as TaskEvent & { tasks?: unknown })?.tasks)
      ) {
        const next = new Set(tasks.filter((t) => !t.ambient && isBackgroundAgent(t)).map((t) => t.id))
        for (const p of this.agents.values()) {
          if (p.taskId && this.background.has(p.taskId) && !next.has(p.taskId)) this.remove(p)
        }
        this.background = next
        return true
      }
      const raw = evt.raw as TaskEvent
      const taskId = raw?.task_id
      if (
        !taskId ||
        typeof taskId !== 'string' ||
        raw.ambient ||
        (raw.task_type && !isBackgroundAgent({ taskType: raw.task_type }))
      )
        return false
      const toolId = typeof raw.tool_use_id === 'string' ? raw.tool_use_id : undefined
      let p = this.find(taskId) ?? this.find(toolId)
      if (this.stale(evt.subtype,raw)) return false
      if (
        evt.subtype === 'task_notification' ||
        (evt.subtype === 'task_updated' &&
          ['completed', 'failed', 'stopped', 'killed'].includes(raw.patch?.status ?? raw.status ?? ''))
      ) {
        if (raw.run_id) this.closeRun(taskId,raw.run_id)
        if (toolId) this.finished.add(toolId)
        this.finished.add(taskId)
        while (this.finished.size>256) this.finished.delete(this.finished.values().next().value!)
        return this.finishTask(taskId)
      }
      if (evt.subtype !== 'task_started' && evt.subtype !== 'task_progress' && evt.subtype !== 'task_updated')
        return false
      if (
        !p &&
        !this.background.has(taskId) &&
        !(evt.subtype === 'task_started' && (raw.subagent_type || raw.task_type === 'local_agent'))
      )
        return false
      if (p && evt.subtype==='task_started' && p.taskId &&
          (raw.run_id ? p.runId!==raw.run_id : !toolId || p.id!==toolId)) {
        this.remove(p)
        p = undefined
      }
      p ??= this.ensure(toolId || taskId, taskId)
      if (evt.subtype === 'task_started' && raw.is_backgrounded) this.background.add(taskId)
      p.taskId = taskId
      if (toolId && p.id === taskId && toolId !== taskId) {
        this.agents.delete(p.id)
        p.id = toolId
        this.agents.set(p.id, p)
      }
      if (raw.run_id) p.runId = raw.run_id
      if (raw.waiting_for!==undefined) p.waitingFor=raw.waiting_for??undefined
      if (raw.subagent_type) p.type = brief(raw.subagent_type)
      if (evt.subtype === 'task_started') p.description = brief(raw.description)
      if (raw.patch?.description) p.description = brief(raw.patch.description)
      if (evt.subtype === 'task_progress') {
        const summary = brief(raw.summary) || brief(raw.description)
        if (summary && summary !== p.description) p.summary = summary
        p.lastTool = brief(raw.last_tool_name, 60)
        const count = raw.usage?.tool_uses
        if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0)
          p.toolCount = Math.max(count, p.toolCount ?? 0)
      }
      return recordActivity(p, true)
    }
    if (evt.kind === 'result') {
      const before = this.agents.size
      for (const p of this.agents.values()) if (!p.taskId || !this.background.has(p.taskId)) this.remove(p)
      return this.agents.size !== before
    }
    if (evt.kind !== 'assistant' && evt.kind !== 'user') return false
    const raw = evt.raw as { parent_tool_use_id?: string; agent_id?: string; task_description?: string }
    const parent = raw?.parent_tool_use_id || raw?.agent_id
    if (!parent && evt.kind === 'assistant') return false
    if (parent && this.finished.has(parent)) return false
    let child = this.find(parent) ?? this.find(raw?.agent_id)
    if (!child && typeof parent === 'string' && parent && evt.kind === 'assistant') {
      if (this.finished.has(parent) || (raw.agent_id && this.finished.has(raw.agent_id))) return false
      child = this.ensure(parent, raw.agent_id)
    }
    if (child && raw.agent_id) child.taskId = raw.agent_id
    if (child && evt.kind==='assistant' && evt.message?.model) child.model=brief(evt.message.model,80)
    let changed = false
    const content = evt.message?.content
    for (const block of Array.isArray(content) ? content : []) {
      if (block?.type === 'tool_result' && block.tool_use_id) {
        const call = this.pending.get(block.tool_use_id)
        if (!call) {
          const p = this.agents.get(block.tool_use_id)
          if (p && (!p.taskId || !this.background.has(p.taskId))) {
            this.remove(p)
            changed = true
          }
          continue
        }
        this.pending.delete(block.tool_use_id)
        const { agent, name, input } = call
        if (agent !== child) recordActivity(agent, true)
        const a = agent.recent.find((a) => a.id === block.tool_use_id)
        if (a) a.state = block.is_error ? 'failed' : 'finished'
        const result =
          typeof block.content === 'string'
            ? block.content
            : Array.isArray(block.content)
              ? block.content[0]?.text
              : undefined
        if (!block.is_error) toolStep(name, input, typeof result === 'string' ? result : undefined)?.(agent)
        changed = true
      }
      if (!child) continue
      if (block?.type === 'text' && evt.kind === 'assistant' && brief(block.text)) {
        child.summary = brief(block.text)
        changed = true
      }
      if (block?.type !== 'tool_use' || typeof block.id !== 'string' || typeof block.name !== 'string') continue
      if (raw.task_description) child.description ??= brief(raw.task_description)
      const a = action(block.id, block.name, block.input, 'started')
      if (['Read','Write','Edit','MultiEdit'].includes(block.name))
        withFile(a, (block.input as {file_path?:unknown})?.file_path, block.name==='Read'?'read':'changed')
      recordAction(child, a)
      if (this.pending.size >= 128) this.pending.delete(this.pending.keys().next().value!)
      const input = ['TodoWrite', 'TaskCreate', 'TaskUpdate', 'update_plan'].includes(block.name)
        ? block.input
        : undefined
      this.pending.set(block.id, { agent: child, name: block.name, input })
      changed = true
    }
    return child ? recordActivity(child, changed) : changed
  }
}
