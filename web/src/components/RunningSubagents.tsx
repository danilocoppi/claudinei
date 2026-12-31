import { useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { runningSubagents, observedWork } from '../subagents'
import { currentStep, ExecutionDetail, minutesSince, useObservationParent } from './ExecutionDetail'
import { FinishedGuidance, Guidance } from './Guidance'
import { useStore } from '../store'
import { useMinuteTick } from '../useMinuteTick'
import type { ChatItem } from '../types'
import type { BackgroundTask } from '../../../shared/background-tasks'
import type { AgentProgress } from '../../../shared/subagent-progress'

const noTasks: BackgroundTask[] = []
const noProgress: AgentProgress[] = []

export function RunningSubagents({
  localId, items,
  backgroundTasks = noTasks,
  progress = noProgress,
  onStopTask,
}: {
  localId?: string
  items: ChatItem[]
  backgroundTasks?: BackgroundTask[]
  progress?: AgentProgress[]
  onStopTask?: (taskId: string) => void
}) {
  const { t } = useTranslation()
  const [openId, setOpenId] = useState<string | null>(null)
  const id = useId()
  const parent=useObservationParent(localId)
  const buttons=useRef(new Map<string, HTMLButtonElement>())
  const running = useMemo(()=>{
    const agents=runningSubagents(items,backgroundTasks,progress)
    const reports=agents.map(a=>({...a.report,description:a.description||a.report.description,
      taskId:a.report.taskId??a.stopId}))
    const rows=observedWork(parent,{sequence:1,via:'snapshot'},{reports,background:backgroundTasks})
    return rows.flatMap(row=>{
      if (row.provider!=='claude' && row.provider!=='codex') return []
      const {ids}=row
      const call='thread' in ids?ids.thread:ids.call
      const task='task' in ids?ids.task:undefined
      const agent=agents.find(a=>a.id===call || (task && (a.stopId===task || a.report.taskId===task)))
      if (!agent) return []
      return [{row,agent}]
    })
  },[items,backgroundTasks,progress,parent.localId,parent.generation,parent.projectId,parent.tabId])
  const permitted=useStore(s=>!localId || !s.me || s.me.isAdmin || s.me.projectIds?.includes(parent.projectId))
  const time=Date.now()
  useMinuteTick(running.some(s=>!!s.row.lastActivityAt))
  if (!permitted) return null
  const drafts=localId && parent.generation && <FinishedGuidance localId={localId} generation={parent.generation}
    active={progress.filter(p=>!p.unavailable).map(p=>p.id)}/>
  if (!running.length) return drafts||null
  const selected=running.find(s=>s.row.key===openId)
  const duplicate=(label:string)=>running.filter(a=>a.row.name===label).length>1
  return (
    <div className="subagents" data-testid="running-subagents" onKeyDown={e=>{
      if (e.key==='Escape' && selected) {
        e.stopPropagation()
        e.preventDefault()
        setOpenId(null)
        buttons.current.get(selected.row.key)?.focus()
        return
      }
      if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return
      const i=running.findIndex(r=>buttons.current.get(r.row.key)===e.target)
      if (i<0) return
      e.preventDefault()
      e.stopPropagation()
      const n=running.length
      const next=e.key==='Home'?0:e.key==='End'?n-1:(i+(e.key==='ArrowLeft'?-1:1)+n)%n
      const key=running[next].row.key
      buttons.current.get(key)?.focus()
      if (selected) setOpenId(key)
    }}>
      <div className="subagents__head">
        <span aria-hidden="true">⚡</span>
        {running.every(s=>s.row.status==='missing') ? t('execution.native') :
          t('chat.subagentsRunning', { count: running.filter(s=>s.row.status!=='missing').length })}
      </div>
      <div className="subagents__chips">
        {running.map(({agent:s,row},index) => {
          const open = row.key===openId
          const label = row.name || s.type || t('chat.subagent')
          const steps = row.plan?.steps??[]
          const now = currentStep(row)
          const hint = row.status==='missing' ? t('execution.missing') : now?.name || row.actions[0]?.file?.path || s.report.recent[0]?.detail || s.report.summary || s.report.lastTool
          const stopId = s.stopId
          const minutes = minutesSince(row,time)
          const quiet = minutes !== undefined && minutes >= 10
          const blocked = !!row.blocked
          return (
            <div key={row.key} className={`subagent${open ? ' open' : ''}`}>
              <button
                type="button"
                className="subagent__chip"
                ref={el=>{if(el) buttons.current.set(row.key,el); else buttons.current.delete(row.key)}}
                aria-label={duplicate(row.name)?label+' · '+t('execution.number',{n:index+1}):undefined}
                aria-expanded={open}
                aria-controls={open ? id : undefined}
                onClick={() => setOpenId(open ? null : row.key)}
              >
                {row.status!=='missing' && <span className="subagent__spinner" aria-hidden="true" />}
                <span className="subagent__body">
                  <span className="subagent__line">
                    <span className="subagent__label">{label}{duplicate(row.name)?' · '+(index+1):''}</span>
                    {!!steps.length && (
                      <span className="subagent__count">
                        {row.plan?.completed}/{steps.length}
                      </span>
                    )}
                    {!open && hint && hint !== label && <span className="subagent__hint">{hint}</span>}
                  </span>
                  {(blocked || quiet) && (
                    <span className="subagent__age" aria-live="off">
                      {blocked && t(row.blocked==='plan'?'progress.status.blocked':row.blocked==='tool'?'execution.tool':'execution.operator')}
                      {blocked && quiet && ' · '}
                      {quiet && <span aria-hidden="true">{t('chat.agentWork.quiet', { minutes })}</span>}
                    </span>
                  )}
                </span>
                <span aria-hidden="true">{open ? '▾' : '▸'}</span>
              </button>
              {onStopTask && stopId && (
                <button
                  type="button"
                  className="subagent__stop"
                  title={t('chat.stopSubagent', { name: label })}
                  aria-label={t('chat.stopSubagent', { name: label })}
                  onClick={() => onStopTask(stopId)}
                >
                  ✕
                </button>
              )}
            </div>
          )
        })}
      </div>
      {drafts}
      {selected && <ExecutionDetail key={openId} row={selected.row} agent={selected.agent} roleName={selected.agent.type} id={id}
        number={duplicate(selected.row.name)?running.indexOf(selected)+1:undefined}/>}
      {selected && localId && parent.generation && selected.row.status!=='missing' &&
        progress.some(p=>p.id===selected.agent.report.id && !p.unavailable) &&
        <Guidance source={{localId,generation:parent.generation,childId:selected.agent.report.id}}/>}
    </div>
  )
}
