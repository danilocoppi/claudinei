// A compact view of public activity. Never include shell arguments, tool output,
// file contents, reasoning, or the instructions passed to the agent here.
export type StepStatus = 'pending' | 'in_progress' | 'done' | 'blocked' | 'review'
export interface AgentStep {
  id: string
  name: string
  status: StepStatus
}
export interface AgentAction {
  id: string
  name: string
  detail: string
  /** Somente a projeção autorizada do servidor preenche este campo. */
  file?: { kind:'read'|'changed'; path:string }
  category?: 'tests' | 'build' | 'lint' | 'git' | 'search'
  state: 'started' | 'finished' | 'failed'
}
export interface AgentProgress {
  id: string
  /** Server receipt time of the latest child activity, in epoch milliseconds. */
  lastActivityAt?: number
  engine?: 'codex'
  taskId?: string
  runId?: string
  description?: string
  type?: string
  model?: string
  unavailable?: boolean
  waitingFor?: 'operator'|'tool'
  summary?: string
  lastTool?: string
  toolCount?: number
  planDeclared?: boolean
  steps: AgentStep[]
  recent: AgentAction[]
}

export const emptyProgress = (id: string): AgentProgress => ({ id, steps: [], recent: [] })

export function brief(value: unknown, limit = 160) {
  if (typeof value !== 'string') return ''
  const line = value
    .slice(0, limit + 1)
    .replace(/\s+/g, ' ')
    .trim()
  return value.length > limit ? line.slice(0, limit - 1) + '…' : line
}

function status(value: unknown): StepStatus | undefined {
  switch (value) {
    case 'completed':
    case 'done':
      return 'done'
    case 'inProgress':
    case 'in_progress':
      return 'in_progress'
    case 'blocked':
    case 'review':
    case 'pending':
      return value
  }
}

export function planSteps(plan: unknown): AgentStep[] | undefined {
  if (!Array.isArray(plan) || plan.length > 100) return
  const steps: AgentStep[] = []
  for (const [i, row] of plan.entries()) {
    const state = status(row?.status)
    const name = brief(row?.content ?? row?.step ?? row?.name)
    if (!state || !name) return
    steps.push({ id: 'plan-' + i, name, status: state })
  }
  return steps
}

export function toolStep(name: string, input: unknown, result?: string) {
  const data = (input ?? {}) as Record<string, unknown>
  if (name === 'TodoWrite' || name === 'update_plan') {
    const steps = planSteps(name === 'TodoWrite' ? data.todos : data.plan)
    if (steps)
      return (p: AgentProgress) => {
        p.planDeclared = true
        p.steps = steps
      }
  }
  if (name === 'TaskCreate') {
    const subject = brief(data.subject)
    const id = result?.slice(0, 200).match(/^Task #(\d+) created\b/i)?.[1]
    if (subject && id)
      return (p: AgentProgress) => {
        if (p.steps.length < 100 && !p.steps.some((step) => step.id === id))
          p.steps.push({ id, name: subject, status: 'pending' })
      }
  }
  if (name === 'TaskUpdate') {
    const id = brief(data.taskId, 64)
    const subject = brief(data.subject)
    const state = status(data.status)
    return (p: AgentProgress) => {
      const task = p.steps.find((step) => step.id === id)
      if (!task) return // Never claim another agent's task from a shared task list.
      p.planDeclared = true
      if (data.status === 'deleted') p.steps = p.steps.filter((step) => step !== task)
      else {
        if (subject) task.name = subject
        if (state) task.status = state
      }
    }
  }
}

// Show the purpose of common commands, never their raw arguments.
function category(command: unknown): AgentAction['category'] {
  if (typeof command !== 'string') return
  const cmd = command.slice(0, 1024)
  if (/\b(?:vitest|jest|pytest|unittest|(?:npm|pnpm|yarn|bun|go|cargo|make) (?:run )?test)\b/.test(cmd))
    return 'tests'
  if (/\b(?:eslint|lint|tsc|ruff)\b/.test(cmd)) return 'lint'
  if (/\b(?:npm|pnpm|yarn|bun|cargo|go) (?:run )?build\b/.test(cmd)) return 'build'
  if (/\bgit (?:diff|status|log|show|ls-files)\b/.test(cmd)) return 'git'
  if (/\b(?:rg|grep|find)\s/.test(cmd)) return 'search'
}

export function action(id: string, name: string, input: unknown, state: AgentAction['state']): AgentAction {
  const data = (input ?? {}) as Record<string, unknown>
  const file = typeof data.file_path === 'string' ? data.file_path.split(/[\\/]/).slice(-2).join('/') : ''
  const detail = brief(data.description) || brief(file) || brief(data.pattern) || brief(data.query)
  return {
    id,
    category: name === 'Bash' || name === 'shell' ? category(data.command) : undefined,
    name: brief(name.replace(/^mcp__.+__/, ''), 60),
    detail,
    state,
  }
}

export function recordAction(p: AgentProgress, a: AgentAction) {
  const index = p.recent.findIndex((prev) => prev.id === a.id)
  if (index !== -1) p.recent[index] = a
  else {
    p.recent.unshift(a)
    if (p.recent.length > 5) p.recent.pop()
  }
}
