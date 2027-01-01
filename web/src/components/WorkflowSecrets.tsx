import {useState} from 'react'
import {useTranslation} from 'react-i18next'
import type {FlowUnit,GrantOptions,GrantInfo,PrivateSpec,Plan,HttpSpec} from '../../../shared/workflows'
import {privateOutcome} from '../privateOutcome'
import {req} from '../api'
import {FlowText} from './WorkflowSteps'

export function privateSteps(steps:Plan['steps']){
  const entries:Record<string,PrivateSpec>=Object.create(null)
  const add=(u:FlowUnit,name:string)=>{
    if(u.kind==='command'&&u.secrets)entries[name]={argv:u.argv,cwd:u.cwd??'.',secrets:u.secrets}
    if(u.kind==='http')entries[name]={method:u.method,url:u.url,fields:u.fields}
  }
  steps.forEach((u,i)=>{
    const name=u.name??'#'+(i+1)
    add(u,name)
    if(u.kind==='parallel')u.members.forEach((m,j)=>add(m,m.name??name+'/'+(j+1)))
  })
  return entries
}
export function localHttp(url:string){
  try{return ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname)}catch{return false}
}

export function SecretFields({item,id,replace}:{item:Extract<FlowUnit,{kind:'command'|'http'}>;id:string;replace:(u:FlowUnit)=>void}){
  const {t}=useTranslation()
  if(item.kind==='http'){
    const update=(idx:number,patch:Partial<HttpSpec['fields'][number]>)=>replace({...item,fields:item.fields.map((f,i)=>idx===i?{...f,...patch}:f)})
    return <>
      <label>{t('flows.method')}<select value={item.method} onChange={e=>replace({...item,method:e.target.value as HttpSpec['method']})}>
        {['GET','POST','PUT','PATCH','DELETE'].map(m=><option key={m}>{m}</option>)}</select></label>
      <FlowText id={id+'-url'} label={t('flows.httpUrl')} value={item.url} set={url=>replace({...item,url})}/>
      {item.fields.map((f,i)=><fieldset key={i}><legend>{t('flows.credential')} {i+1}</legend>
        <FlowText id={id+'-credential'+i} label={t('flows.alias')} value={f.credential} set={credential=>update(i,{credential})}/>
        <FlowText id={id+'-name'+i} label={t('flows.fieldName')} value={f.name} set={name=>update(i,{name})}/>
        <label>{t('flows.delivery')}<select value={f.delivery} onChange={e=>update(i,{delivery:e.target.value as 'header'|'body',prefix:undefined})}>
          <option value="header">{t('flows.header')}</option><option disabled={item.method==='GET'} value="body">{t('flows.body')}</option>
        </select></label>
        <FlowText id={id+'-target'+i} label={t(f.delivery==='header'?'flows.header':'flows.body')} value={f.target} set={target=>update(i,{target})}/>
        {f.delivery==='header'&&<label>{t('flows.prefix')}<select value={f.prefix??''} onChange={e=>update(i,{prefix:e.target.value as typeof f.prefix||undefined})}>
          <option value="">—</option><option value="Bearer ">Bearer</option><option value="Basic ">Basic</option>
        </select></label>}
        <button className="ghost" onClick={()=>replace({...item,fields:item.fields.filter((_,n)=>i!==n)})}>{t('flows.removeField')}</button>
      </fieldset>)}
      <button disabled={item.fields.length>=6} className="ghost" onClick={()=>replace({...item,fields:[...item.fields,
        {name:'TOKEN'+(item.fields.length||''),credential:'',delivery:'header',target:'Authorization',prefix:'Bearer '}]})}>{t('flows.addSecret')}</button>
    </>
  }
  const rows=Object.entries(item.secrets??{}).map(([name,value])=>({name,...typeof value==='string'?{delivery:'env' as const,credential:value}:value}))
  const apply=(items:typeof rows)=>{
    replace({...item,secrets:items.length?Object.fromEntries(items.map(({name,credential,delivery})=>[name,delivery==='env'?credential:{credential,delivery}])):undefined})
  }
  const update=(i:number,p:Partial<typeof rows[number]>)=>apply(rows.map((f,j)=>i===j?{...f,...p}:f))
  const next=Array.from({length:7},(_,i)=>'TOKEN'+(i||'')).find(k=>!rows.some(r=>r.name===k))!
  return <>
    {rows.map((f,i)=><fieldset key={i}><legend>{t('flows.credential')} {i+1}</legend>
      <FlowText id={id+'-credential'+i} label={t('flows.alias')} value={f.credential} set={credential=>update(i,{credential})}/>
      <FlowText id={id+'-name'+i} label={t('flows.fieldName')} value={f.name} set={name=>{if(!rows.some(x=>x.name===name))update(i,{name})}}/>
      <label>{t('flows.delivery')}<select value={f.delivery} onChange={e=>update(i,{delivery:e.target.value as typeof f.delivery})}>
        {(['env','stdin','file'] as const).map(k=><option key={k} value={k}>{t('privateCard.'+k as 'privateCard.env')}</option>)}
      </select></label>
      <button className="ghost" onClick={()=>apply(rows.filter((_,n)=>n!==i))}>{t('flows.removeField')}</button>
    </fieldset>)}
    <button className="ghost" disabled={rows.length>=6} onClick={()=>apply([...rows,{name:next,delivery:'env',credential:''}])}>{t('flows.addSecret')}</button>
  </>
}

export function ConfirmGrant({steps,grant,set}:{steps:Record<string,PrivateSpec>;grant?:GrantOptions;set:(v?:GrantOptions)=>void}){
  const {t}=useTranslation()
  const [q,update]=useState<GrantOptions>({daily:1,days:7})
  function change(p:Partial<GrantOptions>){set(undefined);update({...q,...p})}
  const items=Object.entries(steps)
  const local=items.some(([,s])=>'url' in s&&localHttp(s.url))
  if(!items.length)return null
  return <fieldset className="flow-secrets">
    <legend>{t('flows.withVault')}</legend>
    {items.map(([name,s])=><div key={name}><b>{name}</b>
      {'argv' in s?<><div>{t('privateCard.folder')} <code>{s.cwd??'.'}</code></div>
        <pre tabIndex={0}>{JSON.stringify(s.argv,null,2)}</pre>
        {Object.entries(s.secrets).map(([k,v])=><p key={k}>{typeof v==='string'?v:v.credential} → {k} · {t(('privateCard.'+(typeof v==='string'?'env':v.delivery)) as 'privateCard.env')}</p>)}</>:
        <><pre tabIndex={0}>{s.method} {s.url}</pre>{s.fields.map((f,i)=><p key={i}>{f.credential} → {t(f.delivery==='header'?'flows.header':'flows.body')} · {f.target} {f.prefix}</p>)}</>}
    </div>)}
    <p>{t('flows.noExternal')}</p>
    {items.some(([,s])=>'argv' in s)&&<small>{t('privateCard.disclosure')}</small>}
    <div className="flows-buttons">
      <label>{t('flows.validDays')}<input type="number" min={1} max={365} value={q.days} onChange={e=>change({days:+e.target.value})}/></label>
      <label>{t('flows.usesDay')}<input type="number" min={1} max={1000} value={q.daily} onChange={e=>change({daily:+e.target.value})}/></label>
    </div>
    {items.some(([,s])=>'url' in s)&&<label className="flow-check"><input type="checkbox" checked={!!q.internal}
      onChange={e=>change({internal:e.target.checked})}/>{t('flows.internalOk')}</label>}
    <label className="flow-check"><input type="checkbox" checked={!!grant} disabled={(local&&!q.internal)||!Number.isInteger(q.days)||q.days<1||q.days>365||!Number.isInteger(q.daily)||q.daily<1||q.daily>1000}
      onChange={e=>set(e.target.checked?q:undefined)}/>{t('flows.authorize')}</label>
  </fieldset>
}

export function GrantHistory({project}:{project:number}){
  const {t,i18n}=useTranslation()
  const [rows,show]=useState<GrantInfo[]>()
  const [busy,lock]=useState(false)
  const [error,warn]=useState(false)
  const url='/api/projects/'+project+'/workflows?view=grants'
  const date=(n:number)=>new Date(n).toLocaleString(i18n.language)
  const refresh=async(g?:GrantInfo)=>{
    if(busy)return
    lock(true);warn(false)
    try{
      if(g)await req(url,{method:'POST',body:JSON.stringify({action:'revokeGrant',id:g.flow,revision:g.revision})})
      show(await req<GrantInfo[]>(url,{cache:'no-store'}))
    }catch{warn(true);show(undefined)}finally{lock(false)}
  }
  return <details onToggle={e=>{if(e.currentTarget.open)void refresh()}}>
    <summary>{t('flows.vaultHistory')}</summary>
    {error&&<strong role="alert">{t('flows.unavailable')}</strong>}
    {rows?.length===0&&<p>{t('privateCard.none')}</p>}
    {rows?.map(g=><section key={g.flow+g.revision}>
      <b>{g.name} · v{g.revision}</b>
      <span>{t('privateCard.expire')} {date(g.until)} · {g.daily} / 24 h</span>
      {g.revoked?<small>{t('flowTriggers.revoked')}</small>:<button disabled={busy} className="ghost"
        onClick={()=>{if(window.confirm(t('flows.revokeNote')))void refresh(g)}}>{t('privateCard.revoke')}</button>}
      {g.uses.map((u,i)=><details key={i}><summary>{date(u.at)} · {u.name} · {t(privateOutcome(u.http?'http':'command',u.state))}</summary>
        <pre>{u.operation}</pre></details>)}
    </section>)}
  </details>
}
