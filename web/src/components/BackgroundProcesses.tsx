import { useTranslation } from 'react-i18next'
import { ExecutionToggle, useObservationParent } from './ExecutionDetail'
import { observedWork } from '../subagents'
import { useState } from 'react'
import { isBackgroundAgent, type BackgroundTask } from '../../../shared/background-tasks'

/** Processos que continuam ligados quando o agente termina sua resposta. */
export function BackgroundProcesses({ tasks = [], onStopTask, localId }: {
  localId?:string
  tasks?: BackgroundTask[]
  onStopTask: (taskId: string) => Promise<unknown>
}) {
  const { t } = useTranslation()
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState('')
  const stop = async (taskId: string) => {
    setPending(taskId)
    setError('')
    try { await onStopTask(taskId) }
    catch (err) { setError(err instanceof Error ? err.message : String(err)) }
    finally { setPending(null) }
  }
  const parent=useObservationParent(localId)
  const processes=observedWork(parent,{via:'snapshot',sequence:1},
    {background:tasks.filter(t=>!isBackgroundAgent(t))}).flatMap(row=>{
      if(row.provider!=='process') return []
      const id=row.ids.process
      const task=tasks.find(t=>t.id===id)
      return task?[{task,row}]:[]
    })
  if (!processes.length) return null
  return (
    <details className="background-processes" data-testid="background-processes">
      <summary>{t('chat.backgroundProcesses', { count: processes.length })}</summary>
      <ul>
        {processes.map(({task,row}) => (
          <li key={row.key}>
            <ExecutionToggle row={row} label={row.name||t('execution.process')}/>
            {task.taskType === 'local_bash' && <code>Shell</code>}
            <button type="button" className="ghost" disabled={pending !== null} onClick={() => { void stop(task.id) }}
              aria-label={t('chat.stopSubagent', { name: task.description || task.id })}>
              {t('chat.stopBackgroundProcess')}
            </button>
          </li>
        ))}
      </ul>
      {error && <p role="alert">{error}</p>}
    </details>
  )
}
