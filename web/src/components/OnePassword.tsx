import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { req } from '../api'
import { Dialog } from './PrivateDialogFrame'

type Mode='app'|'service'|'connect'
type Status={mode:Mode;account?:string;error?:string;path?:string;version?:string;precedence?:boolean;memory:boolean;last?:{at:number;error?:string}}
type Close={close:()=>void}
type Row={id:string;name:string;section?:string}
type Alias={name:string;label:string;fields:string[];ref:string}
const secure=()=>location.protocol==='https:'||['127.0.0.1','localhost','[::1]'].includes(location.hostname)
const privateInput={autoComplete:'off',autoCorrect:'off',autoCapitalize:'off',spellCheck:false} as const
function useVault(){
  const [busy,wait]=useState(false)
  const [error,fail]=useState('')
  const active=useRef<AbortController|undefined>(undefined)
  useEffect(()=>()=>active.current?.abort(),[])
  async function call<T>(body:object,receive:(data:T)=>void){
    if(!secure())return
    active.current?.abort()
    const ac=active.current=new AbortController()
    wait(true);fail('')
    try{
      const data=await req<T>('/api/private/vault',{method:'POST',body:JSON.stringify(body),redirect:'error',cache:'no-store',signal:ac.signal})
      if(!ac.signal.aborted)receive(data)
    }catch(e){
      if(!ac.signal.aborted)fail((e as {serverError?:string}).serverError||'failed')
    }finally{if(!ac.signal.aborted)wait(false)}
  }
  const {t}=useTranslation()
  const notice=!secure()?<strong role="alert">{t('privateCard.secure')}</strong>:busy?<span role="status">{t('privateCard.checking')}</span>:
    error?<strong role="alert">{t('opVault.'+error,{defaultValue:t('opVault.failed')})}</strong>:null
  return {call,busy,notice}
}

export function Picker({close,select}:Close & {select:(ref:string)=>void}){
  const {t}=useTranslation()
  const {call,busy,notice}=useVault()
  const [path,set]=useState<Row[]>([])
  const [list,items]=useState<Row[]>([])
  const [query,search]=useState('')
  const [connect,manual]=useState(false)
  const [vault,setVault]=useState(''),[item,setItem]=useState('')
  function load(steps:Row[],refresh=false){
    set(steps);items([]);search('')
    if(connect&&steps.length===0)return
    void call<{rows:Row[]}>({action:'list',vault:steps[0]?.id,item:steps[1]?.id,refresh},r=>items(r.rows))
  }
  useEffect(()=>{void call<Status>({action:'status'},s=>s.mode==='connect'?manual(true):load([]))},[])
  const matches=list.filter(x=>(x.name+' '+x.id).toLowerCase().includes(query.toLowerCase()))
  const manualEntry=connect&&!path.length
  const step=['vault','item','field'][path.length]
  return <Dialog title={t('opVault.choose')} close={close}>
    {manualEntry?<><small>{t('opVault.needReference')}</small>
      <label>{t('opVault.vault')}<input data-paste-policy="private" {...privateInput} value={vault} onChange={e=>setVault(e.target.value)}/></label>
      <label>{t('opVault.item')}<input data-paste-policy="private" {...privateInput} value={item} onChange={e=>setItem(e.target.value)}/></label>
      <button disabled={!vault||!item||busy} onClick={()=>load([vault,item].map(id=>({id,name:id})))}>{t('opVault.next')}</button>
    </>:<>
      <strong>{[...path.map(p=>p.name),t('opVault.'+step,{defaultValue:t('opVault.failed')})].join(' › ')}</strong>
      <label>{t('opVault.search')}<input data-paste-policy="private" {...privateInput} type="search" value={query} onChange={e=>search(e.target.value)}/></label>
      <div className="op-choices">{matches.slice(0,100).map(r=>
        <button key={r.id+'-'+r.section} className="ghost" onClick={()=>{
          if(path.length<2)load([...path,r])
          else select('op://'+[path[0].id,path[1].id,r.section,r.id].filter(Boolean).join('/'))
        }}>{r.name}<small>{[r.section,r.id].filter(Boolean).join(' / ')}</small></button>)}</div>
      {!notice&&!matches.length&&<small>{t('privateCard.none')}</small>}
      {matches.length>100&&<small>100 / {matches.length} · {t('opVault.search')}</small>}
    </>}
    {notice}
    <footer>
      {!!path.length&&<button className="ghost" disabled={busy} onClick={()=>load(connect?[]:path.slice(0,-1))}>{t('opVault.back')}</button>}
      {!manualEntry&&<button className="ghost" disabled={busy} onClick={()=>load(path,true)}>{t('opVault.refresh')}</button>}
      <button onClick={close}>{t('privateCard.close')}</button>
    </footer>
  </Dialog>
}

function Reference({value,set}: {value:string;set:(v:string)=>void}){
  const {t}=useTranslation()
  const [open,show]=useState(false)
  return <>
    <label>{t('privateCard.reference')}<input data-paste-policy="private" {...privateInput} maxLength={512} value={value} placeholder="op://…/…/…" onChange={e=>set(e.target.value)}/></label>
    <button className="ghost" onClick={()=>show(true)}>{t('opVault.choose')}</button>
    {open&&<Picker close={()=>show(false)} select={v=>{show(false);set(v)}}/>}
  </>
}

export function VaultSettings({close}:Close){
  const {t,i18n}=useTranslation()
  const {call,busy,notice}=useVault()
  const [status,update]=useState<Status>()
  const [mode,choose]=useState<Mode>('app')
  const [account,name]=useState(''),[host,url]=useState(''),[ref,set]=useState('')
  const [message,say]=useState('')
  const input=useRef<HTMLInputElement>(null)
  const [changed,dirty]=useState(false)
  const apply=changed||(!ref&&status?.mode==='connect')
  function configure(body:object){
    say('')
    void call<Status>(body,r=>{update(r);choose(r.mode);dirty(false);window.dispatchEvent(new Event('claudinei:private'))})
  }
  useEffect(()=>configure({action:'status'}),[])
  useEffect(()=>{const node=input.current;return ()=>{if(node)node.value=''}},[mode])
  function test(withField:boolean){
    say('')
    void call<{ok:boolean;error?:string;at:number;size?:string;account?:string}>({action:'test',ref:withField?ref:undefined},r=>{
      update(s=>s&&({...s,account:r.account??s.account,last:{at:r.at||Date.now(),error:r.error}}))
      say(r.size?t('opVault.size',{size:r.size}):'')
    })
  }
  return <Dialog title={t('opVault.setup')} close={close}>
    {status&&<section className="op-status">
      <strong>{t('opVault.'+status.mode,{defaultValue:t('opVault.failed')})} · {t(status.memory?'opVault.memory':'opVault.environment')}</strong>
      <small>{t('opVault.path')} · {status.path??'—'} {status.version}</small>
      <small>{t('opVault.account')} · {status.account??'—'}</small>
      {status.precedence&&<span>{t('opVault.precedence')}</span>}
      {status.error&&<strong role="alert">{t('opVault.'+status.error,{defaultValue:t('opVault.failed')})}</strong>}
      {status.last&&<span role="status">{t('opVault.last')} · {new Date(status.last.at).toLocaleString(i18n.language)} · {status.last.error?t('opVault.'+status.last.error,{defaultValue:t('opVault.failed')}):t('opVault.success')}</span>}
      {message&&<span role="status">{message}</span>}
    </section>}
    {notice}
    {secure()&&<>
      <label>{t('opVault.mode')}<select value={mode} disabled={busy} onChange={e=>{choose(e.target.value as Mode);dirty(true)}}>
        {(['app','service','connect'] as const).map(k=><option key={k} value={k}>{t('opVault.'+k,{defaultValue:t('opVault.failed')})}</option>)}
      </select></label>
      {mode==='app'?<label>{t('opVault.account')} {t('privateCard.optional')}<input data-paste-policy="private" {...privateInput} value={account} onChange={e=>{name(e.target.value);dirty(true)}}/></label>:<>
        {mode==='connect'&&<label>{t('opVault.host')}<input data-paste-policy="private" {...privateInput} value={host} placeholder="https://…" onChange={e=>{url(e.target.value);dirty(true)}}/></label>}
        <label>Token<input data-paste-policy="private" {...privateInput} key={mode} ref={input} onChange={()=>dirty(true)} type="password" maxLength={16384} disabled={busy}/></label>
      </>}
      <small>{t('opVault.explain')}</small>
      <button className={apply?undefined:"ghost"} disabled={busy} onClick={()=>{
        const token=input.current?.value
        if(input.current)input.current.value=''
        configure({action:'configure',mode,...(mode==='app'?{account:account.trim()||undefined}:{token,...(mode==='connect'?{host}:{})})})
      }}>{t('opVault.apply')}</button>
      {status?.memory&&<button className="ghost" disabled={busy} onClick={()=>configure({action:'reset'})}>{t('opVault.reset')}</button>}
      {status?.mode!=='connect'?<button className={apply||ref?"ghost":undefined} disabled={busy} onClick={()=>test(false)}>{t('opVault.test')}</button>:<small>{t('opVault.needReference')}</small>}
      <Reference value={ref} set={v=>{set(v);say('')}}/>
      <button className={apply||!ref?"ghost":undefined} disabled={!ref||busy} onClick={()=>test(true)}>{t('opVault.check')}</button>
    </>}
    <footer><button className="ghost" onClick={close}>{t('privateCard.close')}</button></footer>
  </Dialog>
}

export function Named({projectId,close}:Close & {projectId:number}){
  const {t}=useTranslation()
  const {call,busy,notice}=useVault()
  const [rows,list]=useState<Alias[]>([])
  const [saved,show]=useState(false)
  const [name,key]=useState(''),[label,title]=useState(''),[fields,names]=useState(''),[ref,set]=useState('')
  function load(action:string,id?:string){
    const data=action==='save'?{name,label,fields:fields.split(',').map(s=>s.trim()).filter(Boolean),ref}:{name:id}
    void call<{rows:Alias[]}>({action,projectId,...data},r=>{
      list(r.rows)
      if(action!=='named'){show(true);key('');title('');names('');set('')}
    })
  }
  useEffect(()=>load('named'),[projectId])
  return <Dialog title={t('opVault.named')} close={close}>
    <small>{t('opVault.info')}</small>
    {rows.map(r=><article key={r.name}>
      <strong>{r.name} · {r.label}</strong><code>{r.fields.join(', ')}</code>
      <button className="ghost" disabled={busy} onClick={()=>{key(r.name);title(r.label);names(r.fields.join(', '));set(r.ref);show(false)}}>{t('opVault.edit')}</button>
      <button className="ghost" disabled={busy} onClick={()=>load('delete',r.name)}>{t('opVault.remove')}</button>
    </article>)}
    {notice}
    {saved&&<span role="status">{t('opVault.saved')}</span>}
    <label>{t('opVault.name')}<input data-paste-policy="private" {...privateInput} value={name} placeholder="DEPLOY" onChange={e=>key(e.target.value)}/></label>
    <label>{t('opVault.label')}<input data-paste-policy="private" {...privateInput} value={label} onChange={e=>title(e.target.value)}/></label>
    <label>{t('opVault.fields')}<input data-paste-policy="private" {...privateInput} value={fields} placeholder="API_TOKEN, CERT" onChange={e=>names(e.target.value)}/></label>
    <Reference value={ref} set={set}/>
    <footer><button className="ghost" onClick={close}>{t('privateCard.close')}</button>
      <button disabled={!secure()||busy||!name||!label||!fields||!ref} onClick={()=>load('save')}>{t('opVault.save')}</button></footer>
  </Dialog>
}
