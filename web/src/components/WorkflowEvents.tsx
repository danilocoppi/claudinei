import {useEffect,useRef,useState} from 'react'
import {useTranslation} from 'react-i18next'
import {githubTypes,localTypes,triggerTypes,type TriggerList,type TriggerSpec,type TriggerType,type NewTrigger} from '../../../shared/workflow-events'
import type {Flow} from '../../../shared/workflows'
import {useStore} from '../store'
import {req} from '../api'
import {FlowText} from './WorkflowSteps'

function example(type:TriggerType):Record<string,unknown>{
  const [kind,result]=type.split('.')
  const common={repo:'org/demo',id:42,title:'Demo',author:'alex'}
  if(type==='webhook')return {number:42,title:'Demo',ref:'v1'}
  if(kind==='issue')return {...common,number:7,...(result==='labeled'?{label:'ok',actor:'alex'}:{})}
  if(kind==='pr')return {...common,number:7,sha:'abc123'}
  if(kind==='check')return {...common,actor:'alex',result:'failure'}
  return {id:'42',...(['race','flow'].includes(kind)?{}:{engine:'codex'}),
    result:kind==='terminal'?'question':kind==='race'?'ready':kind==='flow'?'completed':result}
}
const initial:TriggerSpec={type:'webhook',hourly:20,fields:['title']}
type Props={newPR?:boolean;project:number;flow:Flow;lock:(b:boolean)=>void;busy:boolean}
export function WorkflowEvents({newPR,project,flow,lock,busy}:Props){
  const {t,i18n}=useTranslation()
  const label=(k:string)=>t(('flowTriggers.'+k.replace('.','_')) as 'flowTriggers.title')
  const projects=useStore(s=>s.projects)
  const engines=useStore(s=>s.engines)
  const [spec,set]=useState<TriggerSpec>(newPR?{...initial,type:'pr.opened',fields:['number','title']}:initial)
  const [fields,pick]=useState(spec.fields.join(', '))
  const [sample,write]=useState(JSON.stringify(example(spec.type)))
  const [data,show]=useState<TriggerList>()
  const [result,preview]=useState<string>()
  const [secret,once]=useState<NewTrigger>()
  const [failed,warn]=useState(false)
  const [confirm,ask]=useState<string>()
  const generation=useRef(0)
  const current=useRef(false)
  const local=localTypes.some(v=>v===spec.type)
  const gh=githubTypes.some(v=>v===spec.type)
  const url='/api/projects/'+project+'/workflows/triggers'
  const post=<T,>(body:object)=>req<T>(url,{method:'POST',body:JSON.stringify(body),cache:'no-store'})
  const refresh=async()=>{
    const token=++generation.current
    try{
      const list=await post<TriggerList>({action:'list'})
      if(token===generation.current){show(list);warn(false)}
    }catch{
      if(token===generation.current){show(undefined);once(undefined);warn(true)}
    }
  }
  useEffect(()=>{
    void refresh()
    const timer=setInterval(()=>{if(!current.current&&!document.hidden)void refresh()},15000)
    return ()=>{clearInterval(timer);generation.current++}
  },[project])
  const update=(q:Partial<TriggerSpec>)=>{set(s=>({...s,...q}));preview(undefined)}
  async function perform(action:'rotate'|'revoke'|'trial'|'add',id?:string){
    if(current.current)return
    current.current=true;lock(true);warn(false);ask(undefined)
    const stamp=++generation.current
    try{
      const q={...spec,fields:fields.split(',').map(v=>v.trim()).filter(Boolean)}
      const body=id?{action,id}:{action,spec:q,flow:flow.id,revision:flow.revision,
        sample:action==='trial'?JSON.parse(sample):undefined}
      const out=await post<NewTrigger&{input?:string;reason?:string}>(body)
      if(stamp!==generation.current)return
      if(action==='trial')preview(out.reason&&out.reason!=='pending'?label(out.reason):out.input)
      else{
        once(out.path?out:undefined)
        await refresh()
      }
    }catch{if(stamp===generation.current)warn(true)}
    finally{current.current=false;lock(false)}
  }
  const text=(k:'repo'|'group'|'signal'|'key'|'result')=>
    <FlowText id={k} label={label(k)} value={spec[k]??''} set={v=>update({[k]:v||undefined})}/>
  const keys=Object.keys(example(spec.type))
  const selectKey=(k:'group'|'key')=>spec.type==='webhook'?text(k):<label>{label(k)}
    <select value={spec[k]??''} onChange={e=>update({[k]:e.target.value||undefined})}><option value="">—</option>
      {keys.map(v=><option key={v} value={v}>{label('field_'+v)}</option>)}</select></label>
  const rows=data?.items.filter(x=>x.flow===flow.id)
  const changeType=(type:TriggerType)=>{
    set({...initial,type,group:type==='pr.updated'?'number':undefined})
    write(JSON.stringify(example(type)))
    pick(localTypes.some(x=>x===type)?'id, result':type==='check.failed'?'id, title':'number, title')
    preview(undefined)
  }
  return <>
    <strong>{label('title')} · {flow.name} · v{flow.revision}</strong>
    {failed&&<div role="alert">{label('error')}</div>}
    {secret?.path&&<section role="status">
      <strong>{label('oneTime')}</strong>
      <code>{location.origin+secret.path}</code>
      {secret.signingKey&&<><b>HMAC SHA-256</b><code>{secret.signingKey}</code></>}
      <button onClick={()=>once(undefined)}>{label('hide')}</button>
    </section>}
    {data&&!data.enabled&&<p>{label('off')}</p>}
    {rows?.map(row=><section key={row.id}>
      <b>{label(row.spec.type)} · v{row.revision} {row.spec.repo}</b>
      <small>{!row.active?label('revoked'):row.revision!==flow.revision?label('version'):row.poll?label(row.poll):label('active')}
        {' · '}{row.spec.hourly}/h {row.spec.fields.join(', ')}</small>
      {row.spec.trustSigned&&<strong>{label('trustSigned')}</strong>}
      {row.spec.pinned&&<small>{label('pin')}</small>}
      {row.spec.trustedLabel&&<strong>{label('maintainer')} · {row.spec.trustedLabel}</strong>}
      {row.spec.outsiders&&<strong>{label('risk')}</strong>}
      <div className="flows-buttons">
        {row.active&&row.spec.type==='webhook'&&<button disabled={busy||!data?.enabled} onClick={()=>void perform('rotate',row.id)}>{label('rotate')}</button>}
        {row.active&&<button disabled={busy} className="ghost" onClick={()=>confirm===row.id?void perform('revoke',row.id):ask(row.id)}>
          {label(confirm===row.id?'sure':'revoke')}</button>}
      </div>
      <details><summary>{label('recent')} ({row.events.length})</summary>
        {row.events.map((e,i)=><p key={i}>{new Date(e.at).toLocaleString(i18n.language)} · {label(e.reason==='signal'?'delivered':e.reason)}</p>)}
      </details>
    </section>)}
    {data?.enabled&&flow.enabled&&<section className="flow-event">
      <label>{label('when')}<select value={spec.type} onChange={e=>changeType(e.target.value as TriggerType)}>
        {triggerTypes.map(v=><option key={v} value={v}>{label(v)}</option>)}
      </select></label>
      {spec.type==='webhook'&&<>
        <small>{label('post')}</small>
        <label className="flow-check"><input type="checkbox" checked={!!spec.signed} onChange={e=>update({signed:e.target.checked,trustSigned:undefined})}/>{label('sign')}</label>
        {spec.signed&&<><label className="flow-check"><input type="checkbox" checked={!!spec.trustSigned} onChange={e=>update({trustSigned:e.target.checked})}/>{label('trustSigned')}</label>
          <strong className="private-warning">{label('trustNotice')}</strong></>}
      </>}
      {gh&&<>
        {text('repo')}<small>{label('baseline')}</small>
        {spec.type==='issue.labeled'&&!spec.outsiders&&<>
          <label className="flow-check"><input type="checkbox" checked={spec.trustedLabel!==undefined}
            onChange={e=>update({trustedLabel:e.target.checked?'ok':undefined})}/>{label('maintainer')}</label>
          {spec.trustedLabel!==undefined&&<><FlowText id="label" label={label('field_label')} value={spec.trustedLabel} set={v=>update({trustedLabel:v})}/>
            <strong>{label('untrusted')}</strong></>}
        </>}
        {spec.trustedLabel===undefined&&<label className="flow-check"><input type="checkbox" checked={!!spec.outsiders} onChange={e=>update({outsiders:e.target.checked})}/>{label('outsiders')}</label>}
        {spec.outsiders&&<strong role="alert">{label('risk')}</strong>}
      </>}
      {local&&<>
        <label>{t('flows.targetProject')}<select value={spec.project??project} onChange={e=>update({project:+e.target.value})}>
          {projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>
        {!['race.finished','flow.finished'].includes(spec.type)&&<label>{label('motor')}
          <select value={spec.engine??''} onChange={e=>update({engine:e.target.value||undefined})}><option value="">{label('all')}</option>
            {engines.map(e=><option key={e.id} value={e.id}>{e.label}</option>)}</select></label>}
        {text('result')}
      </>}
      <label className="flow-check"><input type="checkbox" checked={!!spec.pinned} onChange={e=>update({pinned:e.target.checked})}/>{label('pin')}</label>
      {spec.type==='webhook'?<FlowText id="fields" label={label('fields')} value={fields} set={v=>{pick(v);preview(undefined)}}/>:<fieldset><legend>{label('selectFields')}</legend>
        {keys.map(k=><label className="flow-check" key={k}><input type="checkbox" checked={fields.split(', ').includes(k)}
          onChange={e=>{pick(keys.filter(v=>v===k?e.target.checked:fields.split(', ').includes(v)).join(', '));preview(undefined)}}/>
          {label('field_'+k)}</label>)}</fieldset>}
      <div className="flows-buttons">
        <label>{label('maximum')}<input type="number" value={spec.hourly} min={1} max={1000} onChange={e=>update({hourly:+e.target.value})}/></label>
        {selectKey('group')}
      </div>
      <label className="flow-check"><input type="checkbox" checked={spec.signal!==undefined} onChange={e=>update({signal:e.target.checked?'':undefined,key:undefined})}/>{label('send')}</label>
      {spec.signal!==undefined&&<>{text('signal')}{selectKey('key')}<small>{label('match')}</small></>}
      <FlowText id="sample" label={label('sample')} value={sample} set={v=>{write(v);preview(undefined)}} multi/>
      <small>{label('trialNote')}</small>
      {result&&<pre role="status">{result}</pre>}
      <div className="flows-buttons">
        <button className="ghost" disabled={busy} onClick={()=>void perform('trial')}>{label('trial')}</button>
        <button disabled={busy||!!secret||spec.trustedLabel===''||gh&&!spec.repo||spec.signal!==undefined&&(!spec.signal||!spec.key)}
          onClick={()=>void perform('add')}>{label('add')}</button>
      </div>
    </section>}
  </>
}
