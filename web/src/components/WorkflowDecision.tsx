import {useRef,useState} from 'react'
import {useTranslation} from 'react-i18next'
import type {FlowDecision,FlowChoice,FlowNotice,CredentialReview} from '../../../shared/workflows'
import {ReviewedTextarea} from './ReviewedField'
import {deferred} from '../deferred'
import {req} from '../api'
import {useStore} from '../store'
import {useWorkflowInbox,refreshWorkflows} from '../workflowInbox'
import './workflow-decision.css'

const LocalVaultDialog=deferred(()=>import('./LocalVault').then(m=>m.LocalVaultDialog))
const WorkflowsView=deferred(()=>import('./WorkflowsView').then(m=>m.WorkflowsView))
type Answer={run:string;name:string;revision:number;choice:FlowChoice;value?:string;signal?:string}
function VaultReason({d}:{d:FlowDecision}){
  const {t}=useTranslation()
  if(!d.vault)return <>{t(d.title==='daily'?'flows.quotaDay':'flows.vault')}</>
  return <>{t(('localVault.wait_'+d.vault.reason) as 'localVault.wait_locked',{name:d.vault.credential})}</>
}

function Review({project,d}:{project:number;d:FlowDecision}){
  const {t,i18n}=useTranslation()
  const [review,set]=useState<CredentialReview>()
  const [state,mark]=useState<'busy'|'error'|'done'>()
  const guard=useRef(false)
  const submit=async()=>{
    if(guard.current)return
    guard.current=true
    mark('busy')
    try{
      const result=await req<CredentialReview>('/api/projects/'+project+'/workflows',{method:'POST',cache:'no-store',
        body:JSON.stringify({action:'reviewCredential',id:d.run,revision:d.revision,name:d.name,proof:review?.proof})})
      if(!review){set(result);mark(undefined)}
      else{mark('done');refreshWorkflows()}
    }catch{mark('error');set(undefined);refreshWorkflows()}
    finally{guard.current=false}
  }
  if(state==='done')return <span role="status">{t('flows.recorded')}</span>
  return <div className="flow-answer">
    {review&&<>
      <b>{review.credentials.join(', ')}</b>
      <small>{t('localVault.scope',{version:review.version,daily:review.daily,until:new Date(review.until).toLocaleString(i18n.language)})}</small>
      {'url' in review.operation?<code>{review.operation.method} {review.operation.url}</code>:
        <code>{review.operation.cwd||'.'} · {JSON.stringify(review.operation.argv)}</code>}
      <code>{JSON.stringify('url' in review.operation?review.operation.fields:review.operation.secrets)}</code>
    </>}
    {state==='error'&&<small role="alert">{t('localVault.changed')}</small>}
    <button type="button" disabled={state==='busy'} onClick={submit}>{t(review?'localVault.rebind':'localVault.review')}</button>
  </div>
}
export function FlowAnswerCard({decision:d,send,disabled=false}:{decision:FlowDecision;send:(a:Answer)=>Promise<void>;disabled?:boolean}){
  const {t}=useTranslation()
  const [text,edit]=useState('')
  const [state,set]=useState<'saving'|'ok'|'changed'|'offline'>()
  const guard=useRef(false)
  const act=async(choice:FlowChoice,value?:string)=>{
    if(guard.current||disabled)return
    guard.current=true
    set('saving')
    try{
      await send({run:d.run,name:d.name,revision:d.revision,choice,value,signal:d.signal})
      set('ok')
    }catch(e){
      set(((e as {status?:number})?.status??e)===409?'changed':'offline')
      guard.current=false
    }
  }
  return <fieldset className="flow-answer" disabled={disabled||state==='saving'||state==='ok'||state==='changed'}
    onKeyDown={e=>{if(e.key==='Enter'&&e.repeat)e.preventDefault()}}>
    <legend>{d.name}</legend>
    <strong>{d.kind==='vault'?<VaultReason d={d}/>:d.title}</strong>
    {d.kind==='approval'&&<div>
      <button onClick={()=>void act('approve')}>{t('flows.approve')}</button>
      <button className="ghost" onClick={()=>void act('deny')}>{t('flows.deny')}</button>
    </div>}
    {d.kind==='ask'&&<div>{d.choices?.map(s=><button key={s} onClick={()=>void act('answer',s)}>{s}</button>)}</div>}
    {d.kind==='uncertain'&&<p>{t('flows.uncertainNote')}</p>}
    {(d.kind==='signal'||d.kind==='uncertain')&&<>
      <label>{d.signal??t('flows.result')}{d.json?' (JSON)':''}
        <ReviewedTextarea rows={3} maxLength={4000} pasteField="flowTask" reviewKey={d.run+'/'+d.name} value={text} onChange={e=>edit(e.target.value)}/>
      </label>
      {d.kind==='signal'?<button onClick={()=>void act('signal',text)}>{t('flows.sendSignal')}</button>:
      <div>
        <button onClick={()=>void act('confirm',text)}>{t('flows.verified')}</button>
        <button className="ghost" onClick={()=>void act('reject')}>{t('flows.reject')}</button>
      </div>}
    </>}
    <span className="told" aria-live="polite" data-told={t('chat.dockUnseen')}/>
    {state&&<small role="status">{t(state==='saving'?'answerDraft.sending':state==='changed'?'flows.staleDecision':state==='ok'?'flows.recorded':'flows.unavailable')}</small>}
  </fieldset>
}

export function WorkflowRows({items}:{items:FlowNotice[]}){
  const {t}=useTranslation()
  const {open,owner,notice}=useWorkflowInbox()
  const projects=useStore(s=>s.projects)
  const [unlock,show]=useState(false)
  const [detail,set]=useState<FlowNotice>()
  const toggle=(key?:string)=>useWorkflowInbox.setState({open:key,notice:undefined})
  return <>
    {notice&&<li role="status">{t(notice==='ok'?'flows.recorded':notice==='offline'?'flows.unavailable':'flows.staleDecision')}</li>}
    {items.map(item=>{
      const project=projects.find(p=>p.id===item.project)
      if(!project)return null
      const expanded=open===item.key
      return <li key={item.key} onKeyDown={e=>{
        if(e.key==='Escape'&&!e.defaultPrevented){e.stopPropagation();toggle();e.currentTarget.querySelector('button')?.focus()}
      }}>
        <div className="decision-head">
          <button type="button" className="decision-row" aria-expanded={expanded} onClick={()=>toggle(expanded?undefined:item.key)}>
            <span className="decision-row__source"><strong>{project.name}</strong>{t('flows.title')}</span>
            <span className="decision-row__request"><strong>{item.label}</strong>
              {'draft' in item?t('flows.reviewScript'):item.decision.kind==='vault'?<VaultReason d={item.decision}/>:item.decision.title}</span>
            <span className="decision-row__open">{t('studio.resolveHere')} ›</span>
          </button>
        </div>
        {expanded&&<div className="decision-detail">
          {'decision' in item&&<FlowAnswerCard decision={item.decision} send={async({run,...answer})=>{
            try{
              await req('/api/projects/'+item.project+'/workflows?view=page',{method:'POST',
                body:JSON.stringify({action:'decide',id:run,...answer})})
              if(useWorkflowInbox.getState().owner===owner&&useWorkflowInbox.getState().open===item.key)
                useWorkflowInbox.setState({open:undefined,notice:'ok'})
            }finally{refreshWorkflows()}
          }}/>}
          {'decision' in item&&item.decision.kind==='vault'&&item.decision.title!=='daily'&&
            (item.decision.vault?.reason==='renew'?<Review key={item.decision.revision} project={item.project} d={item.decision}/>:
              <button onClick={()=>show(true)}>{t(item.decision.vault?.reason==='locked'?'localVault.open':
                item.decision.vault?.reason==='missing'?'localVault.add':'localVault.manage')}</button>)}
          <button className="ghost" onClick={()=>set(item)}>{t('draft' in item?'flows.reviewScript':'flows.timeline')}</button>
        </div>}
      </li>
    })}
    {unlock&&<LocalVaultDialog key={owner} close={()=>{show(false);refreshWorkflows()}}/>}
    {detail&&projects.some(p=>p.id===detail.project)&&<WorkflowsView projectId={detail.project}
      review={'draft' in detail?detail.draft:undefined} initialRun={'decision' in detail?detail.decision.run:undefined}
      close={()=>{set(undefined);refreshWorkflows()}}/>}
  </>
}
