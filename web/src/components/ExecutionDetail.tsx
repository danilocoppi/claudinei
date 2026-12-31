import { ParentHint } from './ExecutorPanel'
import type { RunningSubagent } from '../subagents'
import { AssistantMarkdown } from './MessageBlock'
import { useId, type ReactNode, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { freshness, type ObservedExecution, type ParentExecution } from '../../../shared/execution-observations'
import type { AgentAction, StepStatus } from '../../../shared/subagent-progress'
import { useStore } from '../store'
import { useMinuteTick } from '../useMinuteTick'

const icons: Record<StepStatus, string> = { done:'✓', in_progress:'◐', blocked:'!', pending:'○', review:'◎' }

/** Uma leitura por vez. O legado sem geração nunca é unido a outro instantâneo. */
export function useObservationParent(localId=''):ParentExecution {
  const projectId = useStore(s=>s.sessions[localId]?.projectId)
  const tabId = useStore(s=>s.sessions[localId]?.tabId)
  const generation = useStore(s=>s.sessions[localId]?.generation)
  return {projectId:projectId??0,tabId:tabId??'',generation:generation??'',localId}
}

export function currentStep(row:ObservedExecution) {
  return row.plan?.steps.find(s=>s.status==='blocked') ?? row.plan?.steps.find(s=>s.status==='in_progress')
}

export function minutesSince(row:ObservedExecution, now:number) {
  const f=freshness(row,now)
  if (f.kind==='quiet'||f.kind==='recent') return Math.floor(f.elapsedMs/60000)
}

function Activity({entry:a}:{entry:AgentAction}) {
  const {t}=useTranslation()
  const kind = a.name==='Bash'||a.name==='shell' ? a.category || 'shell'
    : a.name==='Read' ? 'read' : ['Write','MultiEdit','Edit'].includes(a.name) ? 'edit'
    : ['Glob','Grep','WebSearch'].includes(a.name) ? 'search' : undefined
  return <li className={'subagent__row is-'+a.state}>
    <span aria-hidden="true">{a.state==='failed'?'!':a.state==='finished'?'✓':'◐'}</span>
    <span>{a.file ? t(`execution.${a.file.kind}`)+' · '+a.file.path
      : a.detail || (kind ? t(`chat.agentWork.${kind}`) : a.name || t('execution.action'))}</span>
    <small>{t(`chat.agentWork.${a.state}`)}</small>
  </li>
}

export function ExecutionDetail({row,id,roleName,tokens,number,agent}:{
  row:ObservedExecution; id:string; roleName?:string; tokens?:number|null; number?:number; agent?:RunningSubagent
}) {
  const {t,i18n}=useTranslation()
  const [instructions,show]=useState(false)
  const {summary,lastTool,toolCount}=agent?.report??{}
  const now=currentStep(row)
  const {plan,actions,status}=row
  const end=['completed','failed','stopped'].includes(status)
  const missing=t('execution.missing')
  const origin=t(row.provider==='process'?'execution.process':row.provider==='hermes'?'execution.hermes':'execution.native')
  const minutes=minutesSince(row,Date.now())
  const last=minutes===undefined?missing:minutes===0?t('execution.fresh'):t('chat.agentWork.lastActivity',{minutes})
  const name=roleName || (row.provider==='codex'?'Codex':row.provider==='claude'?'Claude':origin)
  return <section className="subagent__detail" id={id} aria-label={row.name||name} tabIndex={0}>
    <div className="subagent__top">
      <strong>{name}{number!=null?' · '+t('execution.number',{n:number}):''}</strong>
      <span className="subagent__type">{name!==origin?origin+' · ':''}{t(`execution.${status}`)}</span>
    </div>
    <dl className="execution-facts">
      {row.name && <><dt>{t('execution.goal')}</dt><dd>{row.name}</dd></>}
      {row.model && <><dt>{t('execution.model')}</dt><dd>{row.model}</dd></>}
      {end ? <><dt>{t('execution.outcome')}</dt><dd>{t(`execution.${status}`)}</dd></> : <>
        <dt>{t('execution.now')}</dt><dd>{now?.name||missing}</dd>
        {row.blocked && <><dt>{t('execution.blocker')}</dt><dd>{t(`execution.${row.blocked}`)}</dd></>}
      </>}
      <dt>{t('execution.last')}</dt><dd aria-live="off">{last}</dd>
      {row.provider==='hermes' && tokens!=null && <><dt>Tokens</dt><dd>{tokens?.toLocaleString(i18n.language)??missing}</dd></>}
    </dl>
    {summary && summary!==row.name && summary!==now?.name && <p className="subagent__note">{summary}</p>}
    {plan && <div className="subagent__heading">{t('execution.steps')}
      <progress max={plan.total} value={plan.completed} aria-label={t('execution.steps')}/>
        {t('progress.count',{done:plan.completed,total:plan.total})}
    </div>}
    {plan && <ul className="subagent__steps">{plan.steps.map(step=>
      <li className={'subagent__row is-'+step.status} key={step.id}>
        <span aria-hidden="true">{icons[step.status]}</span><span>{step.name}</span>
        <small>{t(`progress.status.${step.status}`)}</small>
      </li>)}</ul>}
    {(!!actions.length || !!toolCount) && <div className="subagent__heading">{t('chat.agentWork.recent')}
      {!!toolCount && <span>{t('chat.agentWork.tools',{count:toolCount})}</span>}</div>}
    {lastTool && <p className="subagent__note">{t('chat.agentWork.lastTool',{name:lastTool})}</p>}
    {!!actions.length && <ul className="subagent__activity">{actions.map(a=>
      <Activity key={a.id} entry={{...a,detail:agent?.report.recent.find(x=>x.id===a.id)?.detail??''}}/>)}</ul>}
    {agent && <ParentHint id={row.parent.localId} name={row.name||name}/>}
    {agent?.prompt && <div className="subagent__instructions">
      <button type="button" aria-expanded={instructions} onClick={()=>show(!instructions)}>
        <span aria-hidden="true">{instructions?'▾':'▸'}</span> {t('chat.subagentPrompt')}
      </button>
      {instructions && <div className="subagent__prompt markdown"><AssistantMarkdown text={agent.prompt}/></div>}
    </div>}
  </section>
}

export function ExecutionToggle({row,label,tokens,children}:{children?:ReactNode;row:ObservedExecution;label:string;tokens?:number|null}) {
  const [open,setOpen]=useState(false)
  const id=useId()
  const button=useRef<HTMLButtonElement>(null)
  useMinuteTick(open && !!row.lastActivityAt)
  return <div className="execution-toggle" onKeyDown={e=>{
    if (open && e.key==='Escape') {
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
      button.current?.focus()
    }
  }}>
    <button type="button" ref={button} className="ghost" aria-expanded={open} aria-controls={open?id:undefined}
      onClick={()=>setOpen(!open)}>{label}<span aria-hidden="true">{open?' ▴':' ▾'}</span></button>
    {open && <><ExecutionDetail row={row} id={id} tokens={tokens}/>{children}</>}
  </div>
}
