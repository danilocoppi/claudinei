import {looksLikePrivateKey} from '../../../shared/vault'
import {useEffect,useRef,useState} from 'react'
import {useTranslation} from 'react-i18next'
import type {VaultInfo,VaultKind,VaultStatus,VaultUse} from '../../../shared/vault'
import {useStore} from '../store'
import {req} from '../api'
import {Dialog} from './PrivateDialogFrame'
import {deferred} from '../deferred'
import './local-vault.css'
const Settings=deferred(()=>import('./OnePassword').then(m=>m.VaultSettings))
const privateField={spellCheck:false,autoCapitalize:'off',autoCorrect:'off'} as const
const types=['token','login','file','totp'] as const
type Submit=(q:object)=>void
type Form='create'|'change'|'unlock'
function Master({action,send,busy}:{action:Form;send:Submit;busy:boolean}){
  const {t}=useTranslation()
  const [length,measure]=useState(0)
  const [weak,warn]=useState(false)
  const creating=action!=='unlock'
  return <form className="vault-grid" onSubmit={e=>{
    e.preventDefault()
    if(busy)return
    const el=e.currentTarget
    const field=(name:string)=>(el.elements.namedItem(name) as HTMLInputElement|null)?.value||undefined
    const payload={action,current:field('current'),password:field('master'),repeat:field('repeat'),hours:Number(field('hours'))||undefined}
    el.reset();measure(0);warn(false)
    send(payload)
  }}>
    {creating&&<><strong className="private-warning">{t('localVault.warning')}</strong><small id="phrase-note">{t('localVault.hint')}</small></>}
    {action==='change'&&<label>{t('localVault.current')}<input data-paste-policy="private" {...privateField} type="password" name="current" autoComplete="current-password" required/></label>}
    <label>{t('localVault.master')}<input data-paste-policy="private" {...privateField} required name="master" type="password" maxLength={1024}
      aria-describedby={creating?'phrase-note':undefined} autoComplete={creating?'new-password':'current-password'}
      onChange={e=>{const s=e.target.value;measure([...s].length);warn([...s.trim()].length<14||new Set(s).size<4)}}/></label>
    {creating&&<>
      <small role="status">{length>0&&<>{t('localVault.length',{count:length})} {weak&&t('localVault.weak')}</>}</small>
      <label>{t('localVault.again')}<input data-paste-policy="private" {...privateField} required type="password" name="repeat" autoComplete="new-password" maxLength={1024}/></label>
    </>}
    {action!=='change'&&<label>{t('localVault.duration')}<select name="hours">
      <option value="0">{t('localVault.restart')}</option><option value="1">1 h</option><option value="8">8 h</option>
    </select></label>}
    <button type="submit" disabled={busy}>{t(action==='create'?'localVault.new':action==='change'?'localVault.change':'localVault.open')}</button>
  </form>
}
function Usage({use,set,remove}:{use:VaultUse;set:(v:VaultUse)=>void;remove:()=>void}){
  const {t}=useTranslation()
  return <section className="vault-grid">
    <div className="vault-line"><b>{use.kind==='http'?'HTTP':t(use.kind==='browser'?'localVault.browser':'localVault.command')}</b>
      <button type="button" className="ghost" onClick={remove}>{t('localVault.remove')}</button></div>
    {use.kind==='command'?<>
      <label>{t('localVault.exe')}<input data-paste-policy="private" {...privateField} required autoComplete="off" value={use.program} onChange={e=>set({...use,program:e.target.value})}/></label>
      <label className="vault-check"><input type="checkbox" checked={!!use.args} onChange={e=>set({...use,args:e.target.checked?[]:undefined})}/>{t('localVault.args')}</label>
      {use.args?<textarea data-paste-policy="private" {...privateField} autoComplete="off" aria-label={t('localVault.args')} value={use.args.join('\n')} onChange={e=>set({...use,args:e.target.value?e.target.value.split('\n'):[]})}/>:
        <small className="private-warning">{t('localVault.any')}</small>}
    </>:use.kind==='http'?<>
      <select aria-label={t('flows.method')} value={use.method} onChange={e=>set({...use,method:e.target.value})}>
        {['GET','POST','PUT','PATCH','DELETE'].map(m=><option key={m}>{m}</option>)}
      </select>
      <label>{t('localVault.url')}<input data-paste-policy="private" {...privateField} type="url" required value={use.url} autoComplete="off" onChange={e=>set({...use,url:e.target.value})}/></label>
      <label className="vault-check"><input type="checkbox" checked={!!use.below} onChange={e=>set({...use,below:e.target.checked})}/>{t('localVault.below')}</label>
      {use.below&&<small className="private-warning">{t('localVault.belowWarn')}</small>}
    </>:<label>{t('localVault.origin')}<input data-paste-policy="private" {...privateField} type="url" required value={use.origin} autoComplete="off" onChange={e=>set({...use,origin:e.target.value})}/></label>}
  </section>
}
function CredentialForm({item,send,busy,cancel}:{item?:VaultInfo;send:Submit;busy:boolean;cancel:()=>void}){
  const {t}=useTranslation()
  const terminals=useStore(s=>s.projects)
  const current=useStore(s=>s.activeLocalId?s.sessions[s.activeLocalId]?.projectId:undefined)
  const [selected,select]=useState(()=>item?.projects??(current?[current]:[]))
  const [query,find]=useState('')
  const available=terminals.filter(p=>p.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a,b)=>Number(b.id===current)-Number(a.id===current))
  const [kind,choose]=useState<VaultKind>(item?.kind??'token')
  const [invalidKey,markKey]=useState(false)
  const [uses,update]=useState<VaultUse[]>(item?.uses??[])
  const [replace,change]=useState(!item)
  const [confirm,ask]=useState(false)
  return <form className="vault-grid" autoComplete="off" onSubmit={e=>{
    e.preventDefault()
    if(busy||confirm)return
    const form=e.currentTarget,fields=new FormData(form)
    const value=fields.get('value')??undefined,username=fields.get('username')??undefined
    for(const x of form.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('[name=value],[name=username]'))x.value=''
    markKey(false)
    send({action:'save',name:fields.get('name'),label:fields.get('label'),kind,value,username,
      projects:selected,anonymous:kind==='file'?fields.has('anonymous'):undefined,uses,id:item?.id,revision:item?.revision})
  }}>
    {!item&&<div className="vault-grid">
      <strong>{t('localVault.quick')}</strong>
      <div className="vault-shortcuts">
        <button type="button" className="ghost" onClick={()=>{choose('token');update([{kind:'command',program:'gh'}])}}>GitHub CLI</button>
        <button type="button" className="ghost" onClick={()=>{choose('file');update([{kind:'command',program:'ssh'}])}}>{t('localVault.ssh')}</button>
        <button type="button" className="ghost" onClick={()=>{choose('token');update([{kind:'http',method:'GET',url:''}])}}>API HTTP</button>
        <button type="button" className="ghost" onClick={()=>{choose('login');update([{kind:'browser',origin:''}])}}>{t('localVault.browser')}</button>
      </div>
    </div>}
    <label>{t('localVault.kind')}<select disabled={!!item} value={kind} onChange={e=>choose(e.target.value as VaultKind)}>
      {types.map(k=><option key={k} value={k}>{t('localVault.'+k as 'localVault.token')}</option>)}
    </select></label>
    <label>{t('localVault.name')}<input data-paste-policy="private" {...privateField} required name="name" defaultValue={item?.name} maxLength={64} pattern="[a-zA-Z][a-zA-Z0-9_.\-]{0,63}" placeholder="deploy"/></label>
    <label>{t('localVault.label')}<input data-paste-policy="private" {...privateField} required name="label" defaultValue={item?.label} maxLength={100}/></label>
    {item&&<label className="vault-check"><input type="checkbox" checked={replace} onChange={e=>change(e.target.checked)}/>{t('localVault.replace')}</label>}
    {replace&&<div className="vault-grid" key={kind}>
      {kind==='login'&&<label>{t('localVault.username')}<input data-paste-policy="private" {...privateField} required name="username" autoComplete="off"/></label>}
      <label>{t('localVault.value')}{kind==='file'?
        <textarea data-paste-policy="private" {...privateField} required name="value" rows={4} maxLength={8192} autoComplete="off"
          onChange={e=>markKey(!!e.target.value&&!looksLikePrivateKey(e.target.value))}/>:
        <input data-paste-policy="private" {...privateField} required type="password" name="value" maxLength={8192} autoComplete="off" placeholder={kind==='totp'?'otpauth://totp/…':undefined}/>}</label>
      {kind==='file'&&invalidKey&&uses.some(u=>u.kind==='command'&&u.program.split('/').at(-1)==='ssh')&&
        <small role="alert" className="private-warning">{t('localVault.keyHint')}</small>}
    </div>}
    <small>{t('localVault.hidden')}</small>
    {kind==='file'&&<>
      <label className="vault-check"><input type="checkbox" name="anonymous" defaultChecked={item?.anonymous}/>{t('localVault.anonymous')}</label>
      <small>{t('localVault.anonymousHint')}</small>
    </>}
    <label>{t('localVault.search')}<input type="search" data-paste-policy="private" {...privateField}
      autoComplete="off" value={query} onChange={e=>find(e.target.value)}/></label>
    <fieldset><legend>{t('localVault.projects')} · {selected.length}</legend>
      {!available.length&&<small>{t('localVault.noProject')}</small>}
      {available.map(p=><label key={p.id}><input type="checkbox" name="projects" value={p.id} checked={selected.includes(p.id)}
        onChange={e=>select(e.target.checked?[...selected,p.id]:selected.filter(id=>id!==p.id))}/>{p.name}</label>)}
    </fieldset>
    <b>{t('localVault.uses')}</b>
    {!uses.length&&<small>{t('localVault.none')}</small>}
    {uses.map((use,i)=><Usage key={i} use={use} remove={()=>update(uses.filter((_,k)=>k!==i))} set={v=>update(uses.map((u,k)=>k===i?v:u))}/>)}
    <div className="vault-line">
      <button className="ghost" type="button" onClick={()=>update([...uses,{kind:'command',program:'',args:[]}])}>+ {t('localVault.command')}</button>
      <button className="ghost" type="button" onClick={()=>update([...uses,{kind:'http',method:'GET',url:''}])}>+ HTTP</button>
      <button className="ghost" type="button" onClick={()=>update([...uses,{kind:'browser',origin:''}])}>+ {t('localVault.browser')}</button>
    </div>
    {item&&<>{confirm&&<strong className="private-warning">{t('localVault.confirm')}</strong>}
      <button type="button" className="ghost" disabled={busy} onClick={()=>confirm?send({action:'delete',id:item.id,revision:item.revision}):ask(true)}>{t('localVault.remove')}</button></>}
    <div className="vault-line"><button type="button" className="ghost" onClick={cancel}>{t('localVault.cancel')}</button>
      <button type="submit" disabled={busy||confirm}>{t('localVault.save')}</button></div>
  </form>
}
function Reset({reset,send,busy}:{reset:NonNullable<VaultStatus['reset']>;send:Submit;busy:boolean}){
  const {t}=useTranslation()
  const [text,type]=useState('')
  const word=t('localVault.eraseWord')
  return <form className="vault-grid" autoComplete="off" onSubmit={e=>{
    e.preventDefault()
    if(!busy&&text===word)send({action:'reset',ticket:reset.ticket,confirm:text})
  }}>
    <strong className="private-warning">{t('localVault.eraseWarn')}</strong>
    {reset.names.length>0&&<ul className="vault-loss">{reset.names.map(name=><li key={name}><code>{name}</code></li>)}</ul>}
    <label>{t('localVault.eraseType',{word})}
      <input data-paste-policy="private" {...privateField} autoComplete="off" required value={text} onChange={e=>type(e.target.value)}/></label>
    <div className="vault-line">
      <button className="ghost" type="button" disabled={busy} onClick={()=>send({action:'status'})}>{t('localVault.cancel')}</button>
      <button className="danger" type="submit" disabled={busy||text!==word}>{t('localVault.erase')}</button>
    </div>
  </form>
}
export function LocalVaultDialog({close}:{close:()=>void}){
  const projects=useStore(s=>s.projects)
  const {t,i18n}=useTranslation()
  const me=useStore(s=>s.me)
  const [data,set]=useState<VaultStatus>()
  const [edit,select]=useState<VaultInfo|'new'|'change'>()
  const [error,fail]=useState('')
  const [busy,wait]=useState(false)
  const [op,settings]=useState(false)
  const [delay,seconds]=useState(0)
  const request=useRef<AbortController|undefined>(undefined)
  const secure=location.protocol==='https:'||['localhost','127.0.0.1','[::1]'].includes(location.hostname)
  const when=(ms:number)=>new Date(ms).toLocaleString(i18n.language)
  async function send(q:object){
    if(!secure||request.current)return
    const ac=request.current=new AbortController()
    fail('');wait(true)
    try{
      const next=await req<VaultStatus>('/api/private/local-vault',{method:'POST',cache:'no-store',redirect:'error',signal:ac.signal,body:JSON.stringify(q)})
      if(ac.signal.aborted)return
      set(next);select(undefined);seconds(Math.ceil(next.retry/1000))
      window.dispatchEvent(new Event('claudinei:private'))
      window.dispatchEvent(new CustomEvent('vault:state',{detail:next.open}))
    }catch(e){
      if(ac.signal.aborted)return
      const err=e as {serverError?:string;retryAfterMs?:number}
      fail(err.serverError??'error')
      if(err.retryAfterMs)seconds(Math.ceil(err.retryAfterMs/1000))
      if(err.serverError==='locked'){set(undefined);select(undefined)}
    }finally{
      if(request.current===ac){request.current=undefined;wait(false)}
    }
  }
  useEffect(()=>{
    void send({action:'status'})
    return ()=>{request.current?.abort();request.current=undefined}
  },[])
  useEffect(()=>{
    if(!delay)return
    const timer=setTimeout(()=>seconds(delay-1),1000)
    return ()=>clearTimeout(timer)
  },[delay])
  useEffect(()=>{
    if(!data?.open)return
    const observe=(e:Event)=>{if(!(e as CustomEvent<boolean>).detail)void send({action:'status'})}
    window.addEventListener('vault:state',observe)
    return ()=>window.removeEventListener('vault:state',observe)
  },[data?.open])
  return <Dialog title={t('localVault.title')} close={close}>
    {!secure?<strong role="alert">{t('privateCard.secure')}</strong>:<>
      {data?.backup&&<p className="vault-path" role="status">{t('localVault.backup',{path:data.backup})}</p>}
      {data?.permissions?<div className="vault-grid">
        <strong role="alert" className="vault-path">{t('localVault.permissions',{path:data.permissions.path,
          mode:data.permissions.mode,expected:data.permissions.folder?'0700':'0600'})}</strong>
        <button disabled={busy} onClick={()=>send({action:'status'})}>{t('localVault.recheck')}</button>
      </div>:data?.reset?<Reset reset={data.reset} send={send} busy={busy}/>:data?.recovery?<section className="vault-grid">
        <strong className="private-warning">{t('localVault.restore')}</strong>
        <span>{t('localVault.details',{amount:data.recovery.count,time:when(data.recovery.at)})}</span>
        <small>{t('localVault.verify')}</small>
        <div className="vault-line">
          <button className="ghost" disabled={busy} onClick={()=>send({action:'lock'})}>{t('localVault.cancel')}</button>
          <button disabled={busy} onClick={()=>send({action:'accept',ticket:data.recovery!.ticket})}>{t('localVault.accept')}</button>
        </div>
      </section>:data?.open?<><div className="vault-line">
        <strong className="vault-on">{data.until?t('localVault.until',{time:when(data.until)}):t('localVault.opened')}</strong>
        <button className="ghost" disabled={busy} onClick={()=>void send({action:'lock'})}>{t('localVault.lock')}</button>
      </div>
        {edit==='change'?<><Master action="change" send={send} busy={busy||delay>0}/><button className="ghost" onClick={()=>select(undefined)}>{t('localVault.cancel')}</button></>:
        edit?<CredentialForm item={edit==='new'?undefined:edit} send={send} busy={busy} cancel={()=>select(undefined)}/>:
        <>
          <div className="vault-line"><button onClick={()=>select('new')}>{t('localVault.add')}</button>
            <button className="ghost" onClick={()=>select('change')}>{t('localVault.change')}</button></div>
          {!data.items.length&&<small>{t('localVault.empty')}</small>}
          {data.items.map(item=>{
            const last=item.last,days=Math.floor((Date.now()-item.updated)/86400000)
            return <article key={item.id}><div className="vault-line"><strong>{item.label}</strong>
              <button className="ghost" onClick={()=>select(item)}>{t('localVault.edit')}</button></div>
              <code>{item.name} · {t('localVault.'+item.kind as 'localVault.token')}</code>
              <small>{t('localVault.projects')} · {item.projects.length} · {t('localVault.uses')} · {item.uses.length}</small>
              <small title={when(item.updated)}>{t('localVault.age',{when:new Intl.RelativeTimeFormat(i18n.language,{numeric:'auto'}).format(-days,'day')})}</small>
              {item.changed?.map(change=>{
                const use=item.uses[change.index]
                if(use?.kind!=='command')return null
                return <div className="vault-grid" key={change.index}>
                  <strong className="private-warning">{change.at?t('localVault.programChanged',{time:when(change.at)}):t('localVault.unavailable')}</strong>
                  <code>{change.path??use.program} {use.args?JSON.stringify(use.args):t('localVault.any')}</code>
                  {change.stamp&&<button type="button" disabled={busy} onClick={()=>send({action:'renew',id:item.id,
                    revision:item.revision,index:change.index,stamp:change.stamp})}>{t('localVault.renew')}</button>}
                </div>
              })}
              {days>=90&&<small className="private-warning">{t('localVault.stale')}</small>}
              {last?<small>{t('localVault.last',{time:when(last.at),who:me?.id===last.owner?me.username:'#'+last.owner,via:t('localVault.'+last.via as 'localVault.card')})}{last.origin&&<> · <bdi>{last.origin}</bdi> · {last.requester} · {projects.find(p=>p.id===last.project)?.name}</>}</small>:
                <small className="private-warning">{t('localVault.unused')}</small>}
            </article>
          })}
        </>}
      </>:data&&<>
        <strong>{t(data.damaged?'localVault.damaged':data.missing?'localVault.missing':'localVault.closed')}</strong>
        {!data.missing&&!data.damaged&&<Master action={data.created?'unlock':'create'} busy={busy||delay>0} send={send}/>}
        {data.created&&<button type="button" className="ghost" disabled={busy}
          onClick={()=>send({action:'previewReset'})}>{t(data.missing||data.damaged?'localVault.restartEmpty':'localVault.forgot')}</button>}
      </>}
      {delay>0&&<small role="status">{t('localVault.wait',{seconds:delay})}</small>}
      {busy&&<span role="status">{t('privateCard.checking')}</span>}
      {error&&<strong role="alert">{t(('localVault.'+error) as 'localVault.error',{defaultValue:t('localVault.error')})}</strong>}
      <small>{t('localVault.risk')}</small>
      <button className="ghost" onClick={()=>settings(true)}>{t('opVault.setup')}</button>
      {op&&<Settings close={()=>settings(false)}/>}
    </>}
    <footer><button className="ghost" onClick={close}>{t('privateCard.close')}</button></footer>
  </Dialog>
}
