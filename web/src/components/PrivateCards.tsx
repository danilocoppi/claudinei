import { watchPrivate } from '../privateState'
import { useEffect, useRef, useState } from 'react'
import {privateOutcome} from '../privateOutcome'
import { Dialog } from './PrivateDialogFrame'
import { useTranslation } from 'react-i18next'
import { useStore } from '../store'
import { req } from '../api'
import type { SessionInfo } from '../types'
import { deferred } from '../deferred'
const LocalVaultDialog=deferred(()=>import('./LocalVault').then(m=>m.LocalVaultDialog))
const VaultSettings=deferred(()=>import('./OnePassword').then(m=>m.VaultSettings))
const Picker=deferred(()=>import('./OnePassword').then(m=>m.Picker))
const Named=deferred(()=>import('./OnePassword').then(m=>m.Named))

type Field={name:string;label?:string;target?:string;prefix?:string;delivery:'file'|'env'|'stdin'|'header'|'body';optional?:boolean;link?:string;credential?:string;credentialLabel?:string}
type Operation={repo?:string;purpose?:string;operation?:'github_repo'|'command'|'http';method?:string;url?:string;fields?:Field[];argv?:string[];cwd?:string;timeout?:number}
type Result='ok'|'denied'|'unavailable'|'unknown'|'expired'|'vault'|'failed'|'timeout'|'cancelled'|'running'|'checking'
type LocalName={id:string;revision:number;name:string;label:string;permitted:boolean;shared?:boolean}
type Card=Operation & {localOpen?:boolean;localNames?:LocalName[];opAvailable?:boolean;id:string;localId:string;tabId:string;generation:string;expires:number;vault:boolean;vaultError?:string;started?:number;state?:Result|'pending';code?:number}
type Entry={ref:string}|{value:string;saveAs?:string}|{credential:string;permit?:{id:string;revision:number}}
const write=(path:string,data:object)=>req<{state:Result}>('/api/private/'+path,{method:'POST',body:JSON.stringify(data),redirect:'error',cache:'no-store'})

function useList<T>(url:string) {
  const [data,set]=useState<{url:string;value:T|undefined}>()
  useEffect(()=>watchPrivate<T>(url,value=>set({url,value})),[url])
  return data?.url===url?data.value:undefined
}
const refresh=()=>window.dispatchEvent(new Event('claudinei:private'))

function Running({card}:{card:Card}) {
  const {t}=useTranslation()
  const [now,tick]=useState(Date.now)
  const [error,fail]=useState(false)
  useEffect(()=>{
    const timer=setInterval(()=>tick(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[])
  return <div className="notice-info">
    <span>{t(privateOutcome(card.operation,card.state==='running'?'running':'checking'))} · {Math.max(0,Math.floor((now-(card.started??now))/1000))} s</span>
    {card.state==='running' && <button onClick={()=>void write(card.id+'/stop',{}).then(refresh,()=>fail(true))}>{t(card.operation==='http'?'flows.httpStop':'privateCard.stop')}</button>}
    {error && <span role="alert">{t('privateCard.unknown')}</span>}
  </div>
}

export function PrivateCards({session}:{session:SessionInfo}) {
  const {t}=useTranslation()
  const [open,setOpen]=useState<string>()
  const [dismissed,dismiss]=useState<string>()
  const [result,setResult]=useState<Result>()
  const project=useStore(s=>s.projects.find(p=>p.id===session.projectId)?.name)
  const engine=useStore(s=>s.engines.find(e=>e.id===session.engine)?.label??session.engine)
  const tab=useStore(s=>s.tabs[session.projectId]?.find(x=>x.tabId===session.tabId)?.name)
  const {localId,generation,tabId}=session
  const cards=useList<Card[]>('/api/private?localId='+encodeURIComponent(localId))
  const card=cards?.find(c=>c.localId===localId&&c.generation===generation&&c.tabId===tabId)
  if(card && (card.state==='running'||card.state==='checking'))return <Running card={card}/>
  if(card && (!card.state||card.state==='pending'))return <div className="notice-info" data-dock="▣" data-word={t('privateCard.title')}>
    <button onClick={()=>{setResult(undefined);setOpen(card.id)}}>{t('privateCard.title')} · {card.repo?'GitHub':card.operation==='http'?'HTTP':t('privateCard.command')}</button>
    {open===card.id && <PrivateDialog key={card.id} card={card} name={[project,tab===session.engine?undefined:tab,engine].filter(Boolean).join(' · ')}
      close={()=>setOpen(undefined)} done={r=>{setOpen(undefined);setResult(r==='running'||r==='checking'?undefined:r);refresh()}}/>}
  </div>
  const state=card?.state??result
  if(!state||state==='pending'||card?.id && dismissed===card.id)return null
  return <div className="notice-info"><span role="status">{t(privateOutcome(card?.operation,state))}
    {card?.vaultError && ' '+t('opVault.'+card.vaultError,{defaultValue:t('opVault.failed')})}
    {card?.code!=null && ' · '+t('privateCard.exit',{code:card.code})}</span>
    <button className="ghost" onClick={()=>{dismiss(card?.id);setResult(undefined)}}>{t('privateCard.close')}</button></div>
}

function Arguments({op}:{op:Operation}) {
  const {t}=useTranslation()
  if(op.operation==='http')return <div className="private-args"><b>{op.method}</b> <code dir="ltr">{op.url}</code>
    <p>{t('flows.httpNote')}</p></div>
  const args=op.argv??[]
  const shell=args.some(a=>/(^|[/\\])(ba|da|z|k|c|fi)?sh$|^(pwsh|powershell|cmd)(\.exe)?$/i.test(a))
  return <>
    {shell && <strong className="private-warning">{t('privateCard.shell')}</strong>}
    <small>{t('privateCard.args',{n:args.length})}</small>
    <ol className="private-args" tabIndex={0}>{args.map((arg,i)=><li key={i}><code>{JSON.stringify(arg)}</code></li>)}</ol>
    <div>{t('privateCard.folder')} <code>{op.cwd}</code> · {op.timeout} s</div>
  </>
}
function SecretInput({field,canRead,disabled,put,github,card}:{card:Card;field:Field;canRead:boolean;disabled:boolean;put:(entry?:Entry)=>void;github:boolean}) {
  const {t}=useTranslation()
  const local=card.localNames??[]
  const suggested=local.find(n=>n.name===field.credential)
  const [source,choose]=useState(suggested?'local:'+suggested.name:field.credential&&canRead?'named':'manual')
  const selected=local.find(n=>source==='local:'+n.name)
  const [remember,keep]=useState(false)
  const [alias,rename]=useState('')
  const raw=useRef('')
  function manual(value:string,save=remember,name=alias){
    raw.current=value
    put(!value||save&&!name?undefined:save?{value,saveAs:name}:{value})
  }
  const vault=source==='op'
  const [picking,pick]=useState(false)
  const [visible,show]=useState(false)
  const [multi,setMulti]=useState(false)
  const input=useRef<HTMLInputElement>(null)
  const label=vault?t('privateCard.reference'):field.label??field.name
  useEffect(()=>{const node=input.current;return ()=>{raw.current='';if(node)node.value=''}},[source])
  return <div className="private-field" role={github?undefined:"group"} aria-label={github?undefined:field.name}>
    {!github && <div><strong>{field.label??field.name}</strong> {field.optional&&t('privateCard.optional')}
      <div><code>{field.name}</code> · {field.delivery==='header'||field.delivery==='body'?
        <>{t(field.delivery==='header'?'flows.header':'flows.body')} <code>{field.target} {field.prefix}</code></>:
        t(`privateCard.${field.delivery}`)}</div>
      {field.link && <a href={field.link} rel="noreferrer noopener" target="_blank">{field.link} ↗</a>}
    </div>}
    {canRead && <label>{t('privateCard.source')}
      <select disabled={disabled} value={source} onChange={e=>{
        const v=e.target.value,n=local.find(item=>'local:'+item.name===v)
        put(n?.permitted&&card.localOpen?{credential:n.name}:v==='named'&&field.credential?{credential:field.credential}:undefined)
        keep(false);rename('');choose(v);show(false);setMulti(false)
      }}>
        <option value="manual">{t('privateCard.manual')}</option>
        {local.map(n=><option key={n.id} value={'local:'+n.name}>{t('localVault.title')} · {n.name} · {n.label}</option>)}
        {card.opAvailable!==false&&<option value="op">1Password</option>}
        {field.credential&&!suggested&&<option value="named">{field.credential} · {field.credentialLabel}</option>}
      </select></label>}
    {selected&&(!card.localOpen?<small role="status">{t('localVault.locked')}</small>:!selected.permitted&&(
      selected.shared?<strong className="private-warning">{t('localVault.shared')}</strong>:
      <div><label className="vault-check"><input key={selected.id} type="checkbox" disabled={disabled} onChange={e=>
        put(e.target.checked?{credential:selected.name,permit:{id:selected.id,revision:selected.revision}}:undefined)}/>{t('localVault.permit')}</label>
        <small>{t('localVault.againUse')}</small></div>))}
    {source!=='named'&&!selected&&<><label>{label}
      <input key={String(vault)} ref={input} autoCapitalize="off" autoCorrect="off" data-paste-policy="private" autoComplete="off" spellCheck={false}
        readOnly={multi} type={visible?'text':'password'} disabled={disabled} maxLength={vault?512:8192}
        placeholder={vault?'op://…/…/…':''} onChange={e=>{setMulti(false);const v=e.target.value;if(vault)put(v?{ref:v}:undefined);else manual(v)}}
        onPaste={e=>{
          e.stopPropagation()
          const v=e.clipboardData.getData('text/plain')
          if(!vault && /[\r\n]/.test(v)){
            e.preventDefault()
            e.currentTarget.value='••••••'
            manual(v);setMulti(true);show(false)
          }
        }}
        onKeyDown={e=>{if(e.key==='Enter')e.preventDefault()}}/>
    </label>
    {!vault&&card.localOpen&&<>
      <label className="vault-check"><input type="checkbox" disabled={disabled} checked={remember}
        onChange={e=>{keep(e.target.checked);manual(raw.current,e.target.checked)}}/>{t('localVault.saveAs')}</label>
      {remember&&<><input aria-label={t('localVault.name')} data-paste-policy="private" autoComplete="off" maxLength={64}
        disabled={disabled} value={alias} onChange={e=>{rename(e.target.value);manual(raw.current,true,e.target.value)}}/>
        <small>{t('localVault.againUse')}</small></>}
    </>}
    {vault&&<button className="ghost" disabled={disabled} onClick={()=>pick(true)}>{t('opVault.choose')}</button>}
    {picking&&<Picker close={()=>pick(false)} select={ref=>{if(input.current)input.current.value=ref;put({ref});pick(false)}}/>}
    {multi?<button className="ghost" onClick={()=>{if(input.current)input.current.value='';manual('');setMulti(false)}}>{t('privateCard.multi')}</button>:<button className="ghost" aria-pressed={visible} onClick={()=>show(!visible)}>{t(visible?'privateCard.hide':'privateCard.show')}</button>}</>}
  </div>
}

export function PrivateDialog({card,name,close,done}:{card:Card;name:string;close:()=>void;done:(s:Result)=>void}) {
  const {t,i18n}=useTranslation()
  const [busy,setBusy]=useState(false)
  const [invalid,setInvalid]=useState('')
  const [hours,setHours]=useState(0)
  const [setup,configure]=useState(false)
  const [box,unlock]=useState(false)
  const initial=()=>Object.fromEntries((card.fields??[]).filter(f=>f.credential&&card.vault&&!card.localNames?.some(n=>n.name===f.credential&&(!card.localOpen||!n.permitted))).map(f=>[f.name,{credential:f.credential!}]))
  const [filled,setFilled]=useState<string[]>(()=>Object.keys(initial()))
  const [reset,setReset]=useState(0)
  const entries=useRef<Record<string,Entry>>(initial())
  const [internal,allow]=useState(false)
  const web=card.operation==='http'
  const local=web&&!!card.url&&['localhost','127.0.0.1','[::1]'].includes(new URL(card.url).hostname)
  const github=!card.fields
  const fields=card.fields??[{name:'GITHUB_TOKEN',label:t('privateCard.token'),delivery:'env' as const}]
  const secure=location.protocol==='https:' || ['localhost','127.0.0.1','[::1]'].includes(location.hostname)
  useEffect(()=>{entries.current=initial();setFilled(Object.keys(entries.current));return ()=>{entries.current=Object.create(null)}},[reset,card.vault,card.localOpen])
  const send=async(deny:boolean)=>{
    if(!secure||busy)return
    setBusy(true)
    const values=entries.current
    const direct=values.GITHUB_TOKEN
    const payload=deny?{deny:true}:github&&!hours&&direct&&!('credential' in direct)&&!('saveAs' in direct)?direct:{values,hours:hours||undefined,internal:web?internal:undefined}
    entries.current=Object.create(null)
    setFilled(Object.keys(initial()));setReset(n=>n+1)
    try {done((await write(card.id,payload)).state)}
    catch(e){
      const reason=(e as {serverError?:string}).serverError
      if(reason==='invalidHeader'){setInvalid('flows.invalidHeader');setBusy(false);return}
      if(reason==='permission'||reason==='locked'){
        setInvalid('localVault.'+reason);setBusy(false);refresh();return
      }
      if(web&&['internal','address'].includes((e as {serverError?:string}).serverError??'')){
        setInvalid((e as {serverError?:string}).serverError==='internal'?'flows.internal':'flows.network')
        setBusy(false);return
      }
      if((e as {status?:number}).status===400){setInvalid((e as {serverError?:string}).serverError==='reference'?'opVault.reference':'privateCard.invalid');setBusy(false);return}
      done((e as {status?:number}).status===409?'expired':'unknown')
    }
  }
  return <Dialog title={t('privateCard.title')} close={close}>
    <strong>{name}</strong>
    {card.purpose && <div className="private-purpose"><small>{t('privateCard.agent')}</small><div>{card.purpose}</div></div>}
    {github?<div>{t('privateCard.about')} <b>api.github.com/repos/{card.repo}</b></div>:<>
      <Arguments op={card}/>
      {web?<label className="flow-check"><input type="checkbox" checked={internal} onChange={e=>allow(e.target.checked)}/>{t('flows.internalOk')}</label>:<div>{t('privateCard.disclosure')}</div>}
    </>}
    <small>{t('privateCard.expire')} {new Date(card.expires).toLocaleTimeString(i18n.language)}</small>
    {!secure && <strong role="alert">{t('privateCard.secure')}</strong>}
    {invalid && <span role="alert">{t(invalid,{defaultValue:t('privateCard.invalid')})}</span>}
    <button className="ghost" disabled={!secure||busy} onClick={()=>{entries.current=Object.create(null);setReset(n=>n+1);unlock(true)}}>{t('localVault.title')}</button>
    {box&&<LocalVaultDialog close={()=>{unlock(false);refresh()}}/>}
    <button className="ghost" disabled={!secure||busy} onClick={()=>{entries.current=Object.create(null);setFilled(Object.keys(initial()));setReset(n=>n+1);configure(true)}}>{t('opVault.setup')}</button>
    {setup&&<VaultSettings close={()=>{configure(false);refresh()}}/>}
    {fields.map(f=><SecretInput card={card} key={reset+':'+f.name+':'+card.localOpen} field={f} disabled={!secure||busy} canRead={card.vault} github={github} put={entry=>{
      if(entry)entries.current[f.name]=entry
      else delete entries.current[f.name]
      setInvalid('');setFilled(Object.keys(entries.current))
    }}/>)}
    {web?null:github?<fieldset><legend>{t('privateCard.duration')}</legend>
      {[0,1,8].map(n=><label key={n}><input type="radio" name="duration" checked={hours===n} disabled={busy||!secure}
        onChange={()=>setHours(n)}/>{n?t('privateCard.allow',{n}):t('privateCard.once')}</label>)}
    </fieldset>:<label>{t('privateCard.duration')}<select value={hours} disabled={busy||!secure} onChange={e=>setHours(Number(e.target.value))}>
      <option value={0}>{t('privateCard.use')}</option>
      {[1,8].map(n=><option key={n} value={n}>{t('privateCard.allow',{n})}</option>)}
    </select></label>}
    {hours>0 && <span>{t('privateCard.repeat')}</span>}
    <footer><button className="ghost" onClick={close}>{t('privateCard.close')}</button>
      <button className="ghost" disabled={!secure||busy} onClick={()=>void send(true)}>{t('privateCard.decline')}</button>
      <button onKeyDown={e=>{if(e.key==='Enter')e.preventDefault()}}
        disabled={!secure||busy||local&&!internal||fields.some(f=>!f.optional&&!filled.includes(f.name))} onClick={()=>void send(false)}>
        {hours?t('privateCard.allow',{n:hours}):t('privateCard.use')}</button></footer>
  </Dialog>
}

type History={permissions:(Operation&{id:string;tabId:string;until:number})[]
  uses:{id:string;at:number;engine:string;tabId:string;state:Result;code:number|null;command:string;operation:string;duration:number|null}[]}
export function PrivateHistory({projectId,close}:{projectId:number;close:()=>void}){
  const {t,i18n}=useTranslation()
  const [manage,setManage]=useState(false)
  const tabs=useStore(s=>s.tabs[projectId])
  const data=useList<History>('/api/private/history?projectId='+projectId)
  const [error,fail]=useState(false)
  const label=(id:string)=>tabs?.find(x=>x.tabId===id)?.name
  const date=(n:number)=>new Date(n).toLocaleString(i18n.language)
  return <Dialog title={t('privateCard.history')} close={close}>
    <button onClick={()=>setManage(true)}>{t('opVault.named')}</button>
    {manage&&<Named projectId={projectId} close={()=>{setManage(false);refresh()}}/>}
    {(!data||error)&&<span role="status">{t('privateCard.noList')}</span>}
    <strong>{t('privateCard.active')}</strong>
    {data?.permissions.length===0&&<small>{t('privateCard.none')}</small>}
    {data?.permissions.map(p=><article key={p.id}>
      <strong>{label(p.tabId)}</strong> · {t('privateCard.expire')} {date(p.until)}
      <div>{p.purpose}</div>
      {p.argv?<Arguments op={p}/>:<div>{p.repo}</div>}
      <button onClick={()=>void write(p.id+'/revoke',{}).then(refresh,()=>fail(true))}>{t('privateCard.revoke')}</button>
    </article>)}
    <strong>{t('privateCard.recent')}</strong>
    {data?.uses.length===0&&<small>{t('privateCard.none')}</small>}
    {data?.uses.map(u=><article key={u.id}>
      <small>{date(u.at)} · {label(u.tabId)??u.engine}</small>
      <div>{t(privateOutcome(u.operation,u.state))}
        {u.code!=null&&' · '+t('privateCard.exit',{code:u.code})}</div>
      <details><summary>{t('privateCard.operation')}</summary><code>{u.command}</code></details>
    </article>)}
    <footer><button onClick={close}>{t('privateCard.close')}</button></footer>
  </Dialog>
}
