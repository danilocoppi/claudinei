import {workflowTask} from '../workflowTask'
import { CodexWaitNotice } from './CodexWaitNotice'
import { localStamp } from '../chat/times'
import {sameAccess} from '../sameAccess'
import { withSibling } from '../../../shared/terminal-tabs'
import { useShallow } from 'zustand/react/shallow'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useStore } from '../store'
import { useMinuteTick } from '../useMinuteTick'
import { fetchTasks, req, type Task } from '../api'
import { ExecutionToggle } from './ExecutionDetail'
import { observedWork } from '../subagents'
import { TaskCost } from './TaskCost'
import { TalkToExecutor } from './ExecutorPanel'
import { UnavailableGuidance } from './Guidance'
import { ExecutorLink } from './ExecutorLink'
import { EngineIcon } from './EngineIcon'

function statusLabel(t: TFunction, status: string): string {
  if (status === 'queued') return t('tasks.queued')
  if (status === 'in_progress') return t('tasks.inProgress')
  if (status === 'completed') return t('tasks.completed')
  if (status === 'failed') return t('tasks.failed')
  return status
}

function StatusChip({ status }: { status: string }) {
  const { t } = useTranslation()
  const label = statusLabel(t, status)
  const color =
    status === 'completed' ? 'var(--ok)'
    : status === 'failed' ? 'var(--err)'
    : status === 'queued' ? 'var(--text-dim)'
    : 'var(--accent)'
  return (
    <span
      style={{
        background: 'color-mix(in srgb, ' + color + ' 14%, var(--surface-solid))', color: 'var(--text)', border: '1px solid ' + color, borderRadius: 999, padding: '2px 10px',
        fontSize: 12, fontWeight: 600,
        animation: status === 'in_progress' ? 'pulse 1.2s infinite' : undefined,
      }}
    >
      {label}
    </span>
  )
}

function TaskEvidence({task}:{task:Task}) {
  const {t}=useTranslation()
  const {status}=task
  if (status!=='queued' && status!=='in_progress' && status!=='completed' && status!=='failed') return null
  // Uma tarefa isolada, sem atribuição a uma sessão ou tentativa presumida.
  const [row]=observedWork({projectId:task.fromProjectId??0,tabId:task.fromTabId??'',localId:'',generation:''},
    {via:'snapshot',sequence:1},{hermes:[{task:{...task,status,parentTaskId:task.parentTaskId??null},attempt:null}]})
  return <ExecutionToggle key={task.executor?.attempt??row.key} row={row} label={t('execution.details')+' #'+task.id} tokens={task.spentTokens}><ExecutorLink task={task}/></ExecutionToggle>
}

export function TasksPanel() {
  const me=useStore(s=>s.me)
  return <TaskList key={JSON.stringify([me?.id,me?.isAdmin,me?.projectIds])}/>
}

function TaskList() {
  const { t, i18n } = useTranslation()
  const tabs=useStore(s=>s.tabs)
  const { tasks:all, setTasks, me } = useStore(useShallow(s=>({tasks:s.tasks,setTasks:s.setTasks,me:s.me})))
  const tasks=me?.isAdmin===false?all.filter(task=>me.projectIds?.includes(task.toProjectId))
    .map(task=>task.fromProjectId!=null && !me.projectIds?.includes(task.fromProjectId)
      ? {...task,restricted:true,executor:undefined,fromProjectId:null,fromProjectName:null,fromEngine:null,fromTabId:null,
        result:null,description:'',parentTaskId:null,rootTaskId:null} :task):all
  const [board,showBoard] = useState(false)
  const [filter,search] = useState('')
  const [pair,compare] = useState<number[]>([])
  const request=workflowTask()
  const focusTask=request.owner===me?.id?request.id:undefined
  const [initialTask]=useState(focusTask)
  useEffect(()=>{
    if(request.id===undefined)return
    workflowTask.setState({id:undefined,owner:undefined})
    if(focusTask){search('#'+focusTask);showBoard(false);expand(focusTask)}
  },[focusTask,request])
  const selected = pair.flatMap(id=>tasks.filter(x=>x.id===id))
  const filtered = tasks.filter(task=>/^#\d+$/.test(filter)?'#'+task.id===filter:[task.toProjectName,task.fromProjectName,task.description,task.fromEngine,task.toEngine ?? task.requestedEngine,'#'+task.id]
    .join(' ').toLowerCase().includes(filter.toLowerCase().trim()))
  const [expanded, expand] = useState<number>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    setLoading(true)
    let live=true
    const before=new Set(useStore.getState().tasks)
    fetchTasks()
      .then(async rows=>{
        if(!initialTask||rows.some(r=>r.id===initialTask)||!live||!sameAccess(useStore.getState().me,me))return rows
        // Tarefas mais antigas que a lista recente passam pela mesma rota de acesso.
        const older=await req<Task[]>('/api/orchestrator/tasks?id='+initialTask)
        return [...older.filter(r=>r.id===initialTask),...rows]
      })
      .then(rows=>{
        if (!live || !sameAccess(useStore.getState().me,me)) return
        const updates=useStore.getState().tasks.filter(t=>!before.has(t))
        const ids=new Set(updates.map(t=>t.id))
        setTasks([...updates,...rows.filter(t=>!ids.has(t.id))])
      })
      .catch((err) => setError((err as Error).message))
      .finally(() => setLoading(false))
    return ()=>{live=false}
  }, [me,setTasks,initialTask])

  return (
    <div className="project-home task-home">
      <h2 className="page-title" style={{ marginTop: 0 }}>{t('tasks.title')}</h2>
      <SilentTasks tasks={tasks}/>
      {!loading&&!error&&initialTask&&filter==='#'+initialTask&&!filtered.length&&<p role="status">{t('execution.missing')}</p>}
      {!loading && <UnavailableGuidance visible={new Set(tasks.map(x=>x.id))}/>}
      <div className="studio studio-box">
        <div className="studio-row">
          <button type="button" className="ghost" aria-pressed={board} onClick={()=>showBoard(!board)}>Kanban</button>
          <input type="search" aria-label={t('studio.filter')} placeholder={t('studio.filter')} value={filter} onChange={e=>search(e.target.value)}/>
          <small>{t('studio.chooseTwo')} · {selected.length}/2</small>
          {!!selected.length && <button className="ghost" onClick={()=>compare([])}>{t('common.cancel')}</button>}
        </div>
        {selected.length===2 && <div className="pair">{selected.map(task=>
          <section className="studio studio-box" key={task.id}>
            <b>#{task.id} · {task.toProjectName} · {withSibling(task.toEngine??task.requestedEngine??"",tabs[task.toProjectId],task.toEngine??task.requestedEngine,task.toTabId??task.requestedTabId)} · {statusLabel(t,task.status)}</b>
            <small>{task.spentTokens?.toLocaleString()??'—'} tokens</small>
            <p>{task.description}</p><p>{task.result??'—'}</p>
          </section>)}</div>}
      </div>
      {error && <p style={{ color: 'var(--err)' }}>{error}</p>}
      {!loading && tasks.length === 0 && !error && (
        <p style={{ color: 'var(--text-dim)' }}>
          {t('tasks.empty')}
        </p>
      )}
      <div className={board?'task-board':'task-list'}>
        {(board?['queued','in_progress','completed','failed']:['']).map(status=>{
          const list=status?filtered.filter(x=>x.status===status):filtered
          return <section key={status} className="task-lane" data-lane={status}>
            {status && <h3>{statusLabel(t,status)} <small>{list.length}</small></h3>}
            {list.map((task) => (
          <div key={task.id} className="glass" style={{ borderRadius: 'var(--radius)', padding: '14px 16px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
              <input type="checkbox" aria-label={t('studio.compare')+' #'+task.id} disabled={!pair.includes(task.id)&&selected.length===2}
                checked={pair.includes(task.id)} onChange={e=>compare(e.target.checked?[...selected.map(x=>x.id),task.id]:pair.filter(id=>id!==task.id))}/>
              <StatusChip status={task.status} />
              <span
                title={task.parentTaskId != null ? t('tasks.parentOf', { id: task.parentTaskId }) : undefined}
                style={{ color: 'var(--text-dim)', fontSize: 12 }}
              >
                {task.parentTaskId != null ? `#${task.id} ← #${task.parentTaskId}` : `#${task.id}`}
              </span>
              <span style={{ color: 'var(--text-dim)', fontSize: 12 }}>{localStamp(task.createdAt, i18n.language)}</span>
            </div>
            <div style={{ color: 'var(--text-dim)', fontSize: 12, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span>{task.restricted?t('execution.missing'):task.fromProjectName ?? t('tasks.operator')}</span>
              <EngineTag project={task.fromProjectId} tab={task.fromTabId} id={task.fromEngine} />
              <span>→</span>
              <span>{task.toProjectName}</span>
              <EngineTag project={task.toProjectId} tab={task.toTabId??task.requestedTabId} id={task.toEngine ?? task.requestedEngine} />
              {task.spentTokens != null && <span className="task-spent">{task.spentTokens.toLocaleString()} tokens</span>}
            </div>
            <div className="task-description">{task.description}</div>
            {task.status === 'queued' && <CodexWaitNotice projectId={task.toProjectId} tabId={task.requestedTabId} engine={task.requestedEngine}/>}
            <TalkToExecutor task={task}/>
            <TaskEvidence task={task}/>
            {filter==='#'+task.id && <ExecutorLink task={task} inspect/>}
            {task.result && (!board || selected.includes(task) ? (
              <div
                style={{
                  marginTop: 8, padding: '8px 10px', borderRadius: 10,
                  background: 'var(--surface)', border: '1px solid var(--border)',
                  color: 'var(--text-dim)', fontSize: 13, whiteSpace: 'pre-wrap',
                }}
              >
                {task.result}
              </div>
            ) : <details><summary>{t('studio.outcome')}</summary><p style={{whiteSpace:'pre-wrap'}}>{task.result}</p></details>)}
            {task.rootTaskId != null && <div style={{marginTop:8}}>
              <button className="ghost" aria-expanded={expanded === task.id} onClick={() => expand(expanded === task.id ? undefined : task.id)}>
                {t('studio.chain')} #{task.rootTaskId} {expanded === task.id ? '▴' : '▾'}
              </button>
              {expanded === task.id && <TaskCost root={task.rootTaskId} />}
            </div>}
          </div>
        ))}
        </section>})}
      </div>
    </div>
  )
}

/** Chip da engine (ícone + rótulo) ao lado do nome do projeto na task — entre
 * engines do MESMO projeto ("Vaexa → Vaexa") é o que diz quem mandou pra quem. */
function EngineTag({ id,project,tab }: { id?: string | null;project:number|null;tab?:string|null }) {
  const tabs=useStore(s=>s.tabs[project??-1])
  const engines = useStore((s) => s.engines)
  if (!id) return null
  const meta = engines.find((e) => e.id === id)
  return (
    <span className="task-engine" title={withSibling(meta?.label??id,tabs,id,tab)}>
      {meta?.icon && <EngineIcon icon={meta.icon} />}
      {withSibling(meta?.label??id,tabs,id,tab)}
    </span>
  )
}

type Silent = {localId:string; projectId:number; minutes:number}
function SilentTasks({tasks}:{tasks:Task[]}) {
  const {t}=useTranslation()
  const sessions=useStore(s=>s.sessions)
  const [rows,set]=useState<Silent[]>([])
  const running=tasks.some(task=>task.status==='in_progress' && task.toTabId && !task.restricted)
  const tick=useMinuteTick(!!running)
  useEffect(()=>{
    if (!running || document.hidden) {set([]);return}
    const ctrl=new AbortController()
    void req<Silent[]>('/api/sessions/silent',{signal:ctrl.signal})
      .then(data=>{if (!ctrl.signal.aborted && Array.isArray(data)) set(data)})
      .catch(()=>{if (!ctrl.signal.aborted) set([])})
    return ()=>ctrl.abort()
  },[running,tick])
  return rows.map(row=>{
    const session=sessions[row.localId]
    const task=tasks.find(k=>!k.restricted && k.status==='in_progress' && k.toProjectId===row.projectId &&
      k.toTabId && k.toTabId===session?.tabId && k.toEngine===session.engine)
    return task && (!task.executor || (task.executor.localId===row.localId && task.executor.generation===session.generation)) && <div key={row.localId} className="studio-row studio-box">
      <span>{t('studio.silence',{id:task.id,minutes:row.minutes})}</span>
      <ExecutorLink key={task.executor?.attempt} task={task} inspect/>
    </div>
  })
}
