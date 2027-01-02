import {useEffect,useState} from 'react'
import {useTranslation} from 'react-i18next'
import {previewCadence} from '../api'
import type {FlowStep,FlowUnit} from '../../../shared/workflows'
import {ReviewedInput} from './ReviewedField'

type Action='up'|'down'|'duplicate'|'remove'
export function rearrange(steps:FlowStep[],i:number,action:Action){
  const list=[...steps]
  if(action==='remove')list.splice(i,1)
  else if(action==='duplicate'){
    const names=new Set(steps.flatMap(s=>[s.name,...s.kind==='parallel'?s.members.map(x=>x.name):[]]))
    const copy=structuredClone(steps[i])
    const rename=(s:FlowUnit)=>{
      if(!s.name)return
      const prefix=s.name.slice(0,74)
      let n=2
      while(names.has(prefix+' '+n))n++
      s.name=prefix+' '+n
      names.add(s.name)
    }
    rename(copy)
    if(copy.kind==='parallel')copy.members.forEach(rename)
    list.splice(i+1,0,copy)
  }else list.splice(i+(action==='up'?-1:1),0,...list.splice(i,1))
  return list.map((s,j)=>{
    const old=steps.includes(s)?steps.indexOf(s):i
    function edge(to:number,linear:boolean){
      if(s.kind==='stop')return 0
      const next=j+1<list.length?j+2:0
      if(linear&&(to===old+2||(!to&&old===steps.length-1)))return next
      if(!to)return 0
      const target=list.indexOf(steps[to-1])
      return target>j?target+1:next
    }
    return {...s,success:edge(s.success,true),failure:edge(s.failure,false)}
  })
}

export function EditButtons({i,steps,set}:{i:number;steps:FlowStep[];set:(steps:FlowStep[])=>void}){
  const {t}=useTranslation()
  const action=(a:Action)=>set(rearrange(steps,i,a))
  return <div className="flows-buttons">
    <button disabled={!i} className="ghost" onClick={()=>action('up')}>↑ {t('flows.up')}</button>
    <button disabled={i===steps.length-1} className="ghost" onClick={()=>action('down')}>↓ {t('flows.down')}</button>
    <button disabled={steps.length>=20} className="ghost" onClick={()=>action('duplicate')}>{t('flows.duplicate')}</button>
    <button className="ghost" onClick={()=>action('remove')}>{t('flows.deleteStep')}</button>
  </div>
}

export function Schedule({value,set,project}:{value:string;set:(v:string)=>void;project:number}){
  const {t,i18n}=useTranslation()
  const match=/^(\d+) (\d+) \* \* (\*|1-5)$/.exec(value)
  const [mode,select]=useState(!value?'manual':!match?'custom':match[3]==='*'?'daily':'workdays')
  const [next,show]=useState<string>()
  useEffect(()=>{
    show(undefined)
    if(!value)return
    let live=true
    const timer=setTimeout(()=>void previewCadence({kind:'cron',expr:value}).then(r=>{
      if(live)show(r.next[0]??'')
    },()=>{if(live)show('')}),280)
    return ()=>{live=false;clearTimeout(timer)}
  },[value])
  const at=match?[match[2],match[1]].map(s=>s.padStart(2,'0')).join(':'):'09:00'
  const change=(m:string,h:string)=>{
    const [hour,minute]=h.split(':')
    select(m)
    set(m==='manual'?'':m==='custom'?value: +minute+' '+ +hour+' * * '+(m==='daily'?'*':'1-5'))
  }
  return <div className="flows-buttons">
    <label>{t('flows.schedule')}<select value={mode} onChange={e=>change(e.target.value,at)}>
      {(['manual','daily','workdays','custom'] as const).map(k=><option value={k} key={k}>{t('flows.'+k as 'flows.schedule')}</option>)}
    </select></label>
    {mode==='custom'?<label>{t('flows.cron')}<ReviewedInput pasteField="flowCron" reviewKey={project} value={value}
      aria-invalid={next===''} placeholder="0 9 * * 1-5" onChange={e=>set(e.target.value)}/></label>:
      mode!=='manual'&&<label>{t('flows.serverTime')}<input type="time" value={at} onChange={e=>{if(e.target.value)change(mode,e.target.value)}}/></label>}
    {next!==undefined&&<small role="status">{next?t('flows.next')+' · '+new Date(next).toLocaleString(i18n.language):t('flows.badTime')}</small>}
  </div>
}

export function stepProblem(s:FlowUnit):string|undefined{
  if(!s.text.trim())return 'text'
  if(s.kind==='agent'&&!s.tabId)return 'target'
  if(s.kind==='command'&&!s.argv[0]?.trim())return 'argv'
  if(s.kind==='http'&&(!s.url||!s.fields.length||s.fields.some(f=>!f.name||!f.credential||!f.target||f.delivery==='body'&&s.method==='GET')))return 'http'
  if(s.kind==='command'&&Object.entries(s.secrets??{}).some(([k,v])=>!k||!(typeof v==='string'?v:v.credential)))return 'secrets'
  if(s.kind==='ask'&&(s.choices.length<2||s.choices.some(x=>!x.trim())||new Set(s.choices.map(x=>x.trim())).size!==s.choices.length))return 'ask'
  if(s.kind==='wait'&&s.ms<1)return 'duration'
  if(s.kind==='signal'&&!s.signal.trim())return 'signal'
  if(s.kind==='parallel'&&s.members.some(stepProblem))return 'parallel'
}
