import {SecretFields} from './WorkflowSecrets'
import { useTranslation } from 'react-i18next'
import { createContext, useContext, useId, useState } from 'react'
import {BoltIcon,ClockIcon,CodeIcon,PageIcon,TerminalIcon,PlayIcon,SettleIcon} from './MenuIcons'
export const ShowMissing=createContext(false)
import type { Flow, FlowUnit, FlowMember, FlowRun, FlowEntry, FlowChoice, FlowAnswer } from '../../../shared/workflows'
import { useStore } from '../store'
import {FlowState} from './WorkflowBoard'
import { ReviewedInput, ReviewedTextarea } from './ReviewedField'

type Kind=FlowUnit['kind']
const memberKinds=['agent','command','http','wait','signal','ask','approval'] as const
export const kinds:Kind[]=[...memberKinds,'condition','parallel','invoke','stop']
export const stepLabel=(k:Kind)=>('flows.'+(k==='approval'?'human':k)) as 'flows.agent'
export function unit(kind:Kind,tabId:string,flowId:string):FlowUnit{
  const text=''
  switch(kind){
    case 'agent':return {kind,text,tabId}
    case 'ask':return {kind,text,choices:[]}
    case 'command':return {kind,text,argv:[],cwd:'.'}
    case 'condition':return {kind,text,equals:''}
    case 'http':return {kind,text,url:'',method:'GET',fields:[]}
    case 'get':return {kind,text,url:''}
    case 'invoke':return {kind,text,flowId}
    case 'signal':return {kind,text,signal:''}
    case 'wait':return {kind,text,ms:60000}
    case 'parallel':return {kind,text,members:[{kind:'agent',text,tabId},{kind:'agent',text,tabId}]}
    default:return {kind,text}
  }
}

export function FlowText({label,value,set,multi=false,id}:{label:string;value:string;set:(v:string)=>void;multi?:boolean;id:string}){
  const missing=/-text$|-signal$/.test(id)&&!value.trim()||id.endsWith('-argv')&&!value.split('\n')[0]?.trim()||
    id.endsWith('-ask')&&(value.split('\n').length<2||value.split('\n').some(v=>!v.trim())||new Set(value.split('\n')).size!==value.split('\n').length)
  const {t}=useTranslation(),msg=useId(),submitted=useContext(ShowMissing)
  const [blurred,touch]=useState(false)
  const error=missing&&(submitted||blurred)?msg:undefined
  return <><label onBlur={()=>touch(true)}>{label}{multi?
    <ReviewedTextarea pasteField="flowTask" aria-invalid={!!error} aria-describedby={error} fieldDetail={label} rows={3} reviewKey={id} value={value}
      onChange={e=>set(e.target.value)}/>:
    <ReviewedInput pasteField="flowTask" aria-invalid={!!error} aria-describedby={error} fieldDetail={label} reviewKey={id} value={value}
      onChange={e=>set(e.target.value)}/>}</label>
    {error&&<small className="flow-missing" id={error}>{t('flows.needed')}</small>}</>
}

export function Seconds({label,ms,set}:{label:string;ms?:number;set:(x?:number)=>void}){
  const {t}=useTranslation()
  const options=[86400000,3600000,60000,1000]
  const [scale,choose]=useState(ms?options.find(v=>ms%v===0)??1000:60000)
  return <div className="flows-buttons"><label>{label}<input type="number" min={1/scale} max={31536000000/scale} step="any" value={ms==null?'':ms/scale}
    onChange={e=>set(e.target.value?Math.round(+e.target.value*scale):undefined)}/></label>
    <label>{t('flows.scale')}<select value={scale} onChange={e=>{
      const factor=+e.target.value
      if(ms)set(Math.round(ms/scale*factor))
      choose(factor)
    }}>
      {(['days','hours','minutes','seconds'] as const).map((k,i)=><option value={options[i]} key={k}>{t('flows.'+k as 'flows.hours')}</option>)}
    </select></label></div>
}

type Props={item:FlowUnit;id:string;project:number;flows:Flow[];replace:(u:FlowUnit)=>void}
export function StepFields({item,id,project,flows,replace}:Props){
  const {t}=useTranslation()
  const projects=useStore(s=>s.projects)
  const tabs=useStore(s=>s.tabs)
  const engines=useStore(s=>s.engines)
  const dest=item.kind==='agent'?item.projectId??project:project
  const available=(p:number)=>(tabs[p]??[]).filter(x=>!x.archived && projects.find(y=>y.id===p)?.engines?.includes(x.engine))
  const first=available(project)[0]?.tabId??''
  const textLabel=item.kind==='agent'?'flows.prompt':item.kind==='approval'?'flows.question':
    item.kind==='stop'?'flows.reasonLabel':'flows.description'
  const schema=item.kind==='agent'?Object.entries(item.returns??{}):[]
  return <>
    <b>{id} · {t(stepLabel(item.kind))}</b>
    {item.kind==='agent' && <>
      <label>{t('flows.targetProject')}<select value={dest} onChange={e=>{
        const p=Number(e.target.value)
        replace({...item,projectId:p,tabId:available(p)[0]?.tabId??''})
      }}>{projects.map(p=><option value={p.id} key={p.id}>{p.name}</option>)}</select></label>
      <label>{t('flows.target')}<select value={item.tabId} onChange={e=>replace({...item,tabId:e.target.value})}>
        {!available(dest).some(x=>x.tabId===item.tabId) && <option value={item.tabId}>{t('flows.missing')}</option>}
        {available(dest).map(x=>{
          const label=engines.find(e=>e.id===x.engine)?.label??x.engine
          return <option key={x.tabId} value={x.tabId}>{x.name===x.engine?label:x.name+' · '+label}
            {available(dest).filter(d=>d.name===x.name && d.engine===x.engine).length>1?' · '+x.tabId.slice(0,6):''}</option>
        })}
      </select></label>
    </>}
    <FlowText label={t(textLabel)} value={item.text} id={id+'-text'} multi={item.kind==='agent'||item.kind==='approval'}
      set={text=>replace({...item,text})}/>
    {item.kind==='command' && <>
      <small>{t('flows.trusted')}</small>
      <FlowText label={t('flows.argv')} value={item.argv.join('\n')} id={id+'-argv'} multi set={s=>replace({...item,argv:s.split('\n')})}/>
      <FlowText label={t('flows.directory')} value={item.cwd??'.'} id={id+'-dir'} set={cwd=>replace({...item,cwd})}/>
    </>}
    {(item.kind==='command'||item.kind==='http')&&<SecretFields item={item} id={id} replace={replace}/>}
    {item.kind==='ask' && <FlowText label={t('flows.choices')} value={item.choices.join('\n')} id={id+'-ask'} multi
      set={s=>replace({...item,choices:s.split('\n')})}/>}
    {item.kind==='signal' && <FlowText label={t('flowTriggers.correlation')} value={item.correlation??''} id={id+'-key'}
      set={v=>replace({...item,correlation:v||undefined})}/>}
    {item.kind==='signal' && <FlowText label={t('flows.signalName')} value={item.signal} id={id+'-signal'} set={signal=>replace({...item,signal})}/>}
    {item.kind==='wait' && <Seconds label={t('flows.delay')} ms={item.ms} set={ms=>replace({...item,ms:ms??0})}/>}
    {item.kind==='condition' && <>
      <FlowText label={t('flows.field')} value={item.field??''} id={id+'-field'} set={field=>replace({...item,field:field||undefined})}/>
      <FlowText label={t('flows.equals')} value={item.equals} id={id+'-equal'} set={equals=>replace({...item,equals})}/>
    </>}
    {item.kind==='invoke' && <label>{t('flows.invoke')}<select value={item.flowId} onChange={e=>replace({...item,flowId:e.target.value})}>
      {!flows.some(x=>x.id===item.flowId) && <option value="">{t('flows.missing')}</option>}
      {flows.map(f=><option value={f.id} key={f.id}>{f.name} · v{f.revision}</option>)}
    </select></label>}
    {item.kind==='parallel' && <>
      {item.members.map((m,i)=><section key={i}>
        <label>{t('flows.type')}<select value={m.kind} onChange={e=>replace({...item,members:item.members.map((x,j)=>
          i===j?unit(e.target.value as Kind,first,'') as FlowMember:x)})}>
          {memberKinds.map(k=><option key={k} value={k}>{t(stepLabel(k))}</option>)}
        </select></label>
        <StepFields item={m} project={project} flows={flows} id={id+'.'+(i+1)}
          replace={u=>replace({...item,members:item.members.map((x,j)=>i===j?u as FlowMember:x)})}/>
      </section>)}
      <div className="flows-buttons">
        <button className="ghost" disabled={item.members.length>=8} onClick={()=>replace({...item,
          members:[...item.members,{kind:'agent',text:'',tabId:first}]})}>{t('flows.member')}</button>
        <button className="ghost" disabled={item.members.length<=2} onClick={()=>replace({...item,members:item.members.slice(0,-1)})}>{t('flows.remove')}</button>
      </div>
    </>}
    <details><summary>{t('flows.more')}</summary>
      <FlowText label={t('flows.stepName')} value={item.name??''} id={id+'-name'} set={name=>replace({...item,name:name||undefined})}/>
      <Seconds label={t('flows.planned')} ms={item.timeoutMs} set={timeoutMs=>replace({...item,timeoutMs})}/>
      {(item.kind==='agent'||item.kind==='command') && <>
        <label className="flow-check"><input type="checkbox" checked={!!item.repeatable}
          onChange={e=>replace({...item,repeatable:e.target.checked,retries:e.target.checked?1:0})}/>{t('flows.retryLabel')}</label>
        {item.repeatable && <div className="flows-buttons">
          <label>{t('flows.retries')}<input type="number" min={0} max={8} value={item.retries??0}
            onChange={e=>replace({...item,retries:+e.target.value})}/></label>
          <Seconds label={t('flows.firstWait')} ms={item.intervalMs??5000} set={intervalMs=>replace({...item,intervalMs})}/>
        </div>}
      </>}
      {item.kind==='agent' && <fieldset><legend>{t('flows.returns')}</legend>
        {schema.map(([name,type],i)=><div className="flows-buttons" key={i}>
          <FlowText label={t('flows.property')} id={id+'-key'+i} value={name} set={k=>{
            if(k!==name && !Object.hasOwn(item.returns??{},k))replace({...item,returns:Object.fromEntries(schema.map((p,j)=>j===i?[k,type]:p))})
          }}/>
          <label>{t('flows.propertyType')}<select value={type} onChange={e=>replace({...item,returns:{...item.returns,[name]:e.target.value as typeof type}})}>
            {(['string','boolean','number'] as const).map(x=><option key={x} value={x}>{t('flows.'+x as 'flows.number')}</option>)}
          </select></label>
          <button className="ghost" onClick={()=>replace({...item,returns:schema.length===1?undefined:Object.fromEntries(schema.filter((_,j)=>i!==j))})}>{t('flows.removeField')}</button>
        </div>)}
        <button className="ghost" disabled={schema.length>=32||schema.some(([k])=>!k)}
          onClick={()=>replace({...item,returns:{...item.returns,'':'string'}})}>{t('flows.addField')}</button>
      </fieldset>}
    </details>
  </>
}

type Decide=(choice:FlowChoice,answer?:FlowAnswer)=>void
function Answer({u,row,busy,decide,id}:{u:FlowUnit;row:FlowEntry;busy:boolean;decide:Decide;id:string}){
  const {t}=useTranslation()
  const [value,set]=useState('')
  const name=row.name
  if(row.state==='uncertain')return <>
    <p role="alert">{t('flows.uncertainNote')}</p>
    <FlowText label={t('flows.result')} value={value} set={set} id={id+name} multi/>
    <div className="flows-buttons">
      <button disabled={busy} onClick={()=>decide('confirm',{name,value})}>{t('flows.verified')}</button>
      <button disabled={busy} className="ghost" onClick={()=>decide('reject',{name})}>{t('flows.reject')}</button>
    </div>
  </>
  if(row.state==='waiting' && u.kind==='signal')return <>
    <FlowText label={u.signal} value={value} set={set} id={id+name} multi/>
    <button disabled={busy} onClick={()=>decide('signal',{name,signal:u.signal,value})}>{t('flows.sendSignal')}</button>
  </>
  if(row.state!=='approval')return null
  return <div className="flows-buttons">{u.kind==='ask'?
    u.choices.map(choice=><button key={choice} disabled={busy} onClick={()=>decide('answer',{name,value:choice})}>{choice}</button>):
    <><button disabled={busy} onClick={()=>decide('approve',{name})}>{t('flows.approve')}</button>
    <button disabled={busy} className="ghost" onClick={()=>decide('deny',{name})}>{t('flows.deny')}</button></>}
  </div>
}

const stepIcons:Record<Kind,typeof CodeIcon>={
  agent:PlayIcon,command:TerminalIcon,code:CodeIcon,wait:ClockIcon,http:BoltIcon,get:BoltIcon,
  signal:BoltIcon,ask:PageIcon,approval:SettleIcon,parallel:SettleIcon,invoke:PlayIcon,condition:CodeIcon,stop:SettleIcon,
}
export function elapsed(ms:number,lang:string){
  const [scale,unit]=ms<1000?[1,'millisecond']:ms<60000?[1000,'second']:ms<3600000?[60000,'minute']:
    ms<86400000?[3600000,'hour']:[86400000,'day']
  return new Intl.NumberFormat(lang,{style:'unit',unit,unitDisplay:unit==='day'?'long':'short',maximumFractionDigits:1}).format(Math.max(0,ms)/scale)
}
export function Timeline({run,busy,decide,openTask}:{run:FlowRun;busy:boolean;decide:Decide;openTask?:(task:number)=>void}){
  const {t,i18n}=useTranslation()
  const date=(at:number)=>new Date(at).toLocaleString(i18n.language,{dateStyle:'short',timeStyle:'short'})
  return <div>
    <b className="sx-title">{t('flows.timeline')}</b>
    <ol className="flow-timeline">{run.journal?.map(row=>{
      const step=run.plan.steps[row.step-1]
      const u=step.kind==='parallel' && row.kind!=='parallel'?
        step.members.find((m,j)=>(m.name??(step.name??'#'+row.step)+'/'+(j+1))===row.name):step
      const Icon=stepIcons[row.kind]??PageIcon
      const branch=step.kind==='parallel'&&row.kind!=='parallel'
      return <li data-state={row.state} className={branch?'flow-branch':''} key={row.name}>
        <div className="flow-head"><strong><Icon/> {row.name} {row.at && '· '+row.at} · {t(stepLabel(row.kind))}</strong><FlowState state={row.state}/></div>
        <small>{t('flows.attempt',{n:row.attempt})} · {date(row.started)}{row.finished?' → '+date(row.finished):''} {row.task && '#'+row.task}</small>
        <div>{row.summary}</div>
        {row.finished!=null&&<small>{t('flows.took')} · {elapsed(row.finished-row.started,i18n.language)}</small>}
        {row.decision&&<small>{row.decision.action==='trigger'?t('flows.autoSignal'):t('flows.who',{id:row.decision.by})} · {date(row.decision.at)}</small>}
        {row.task&&<small>{t('billing.reported')} · {row.tokens?.toLocaleString(i18n.language)??'—'} tokens · API {
          row.costUsd==null?t('usagePage.noPrice'):row.costUsd.toLocaleString(i18n.language,{style:'currency',currency:'USD',maximumFractionDigits:6})
        } {row.partial&&t('billing.incomplete')}</small>}
        {row.task&&openTask&&<button className="ghost" onClick={()=>openTask(row.task!)}>{t('flows.taskLink',{id:row.task})} ›</button>}
        {row.error && row.error!==run.reason && <span>{row.kind==='code'?row.error:t('flows.'+(row.error==='daily'?'quotaDay':row.error) as 'flows.failed')}</span>}
        {row.attempts?.map((a,i)=><small key={i}>{date(a.at)} · {t('flows.'+a.error as 'flows.failed')}</small>)}
        {row.truncated && <small>{t('flows.truncated')}</small>}
        {row.result && <details><summary>{t('flows.result')}</summary><div className="flows-evidence">{row.result}</div></details>}
        {u && row.step===run.step && !['paused','completed','cancelled','failed'].includes(run.state) &&
          <Answer u={u} row={row} busy={busy} decide={decide} id={run.id}/>}
      </li>
    })}</ol>
  </div>
}
