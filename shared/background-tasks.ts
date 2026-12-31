export interface BackgroundTask {
  id: string
  runId?: string
  toolUseId?: string
  description: string
  /** Especialidade do subagente (Explore, general-purpose...), quando houver. */
  type: string
  prompt: string
  /** Tipo nativo da tarefa: local_agent, local_bash, local_workflow, etc. */
  taskType?: string
  ambient?: boolean
}

export function isBackgroundAgent(task: Pick<BackgroundTask, 'taskType'>): boolean {
  // Compatibilidade com snapshots anteriores, que só continham subagent_type.
  return !task.taskType || ['local_agent', 'remote_agent', 'in_process_teammate'].includes(task.taskType)
}

/** Estado de apresentação, independente da disponibilidade para receber mensagens.
 * Em servidores antigos só é seguro inferir o fim do turno se a sessão está livre. */
export function isBackgroundOnly(s: {
  status: string
  backgroundOnly?: boolean
  backgroundTasks?: readonly BackgroundTask[]
}): boolean {
  if (s.status === 'working') return s.backgroundOnly === true
  if (s.status !== 'idle' && s.status !== 'needs_attention') return false
  return s.backgroundOnly ?? !!s.backgroundTasks?.some(task => !task.ambient)
}
