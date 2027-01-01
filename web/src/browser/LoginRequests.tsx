import {useRef,useState} from 'react'
import {useLogins,refreshLogin,writeLogin} from './loginState'
export {useLogins} from './loginState'
import {useTranslation} from 'react-i18next'
import {useStore} from '../store'
import {req} from '../api'
import {deferred} from '../deferred'
import type {LoginCard} from '../../../shared/browser-login'
const Vault=deferred(()=>import('../components/LocalVault').then(m=>m.LocalVaultDialog))
type Choice=LoginCard['choices'][number]
function selected(x?:Choice){return x&&{id:x.id,revision:x.revision,name:x.name}}
function Card({card:c,report}:{card:LoginCard;report:(s:string)=>void}){
  const {t}=useTranslation()
  const project=useStore(s=>s.projects.find(p=>p.id===c.projectId)?.name)
  const tab=useStore(s=>s.tabs[c.projectId]?.find(p=>c.tabId?c.tabId===p.tabId:p.engine===c.engine&&!p.extra)?.name)
  const engine=useStore(s=>s.engines.find(e=>e.id===c.engine)?.label??c.engine)
  const [vault,open]=useState(false),[busy,set]=useState(false),[save,keep]=useState(false)
  const [loginId,login]=useState<string>(),[codeId,otp]=useState<string>()
  const hasLogin=c.fields.some(k=>k!=='code'),hasCode=c.fields.includes('code')
  const choose=(kind:Choice['kind'],id?:string,name?:string)=>c.choices.find(x=>x.kind===kind&&(id===undefined?x.name===name:x.id===id))
  const main=hasLogin?choose('login',loginId,c.credential):undefined
  const code=hasCode?choose('totp',codeId,c.codeCredential??c.credential):undefined
  const remember=c.source==='agent'&&(!hasLogin||main&&main.name===c.credential)&&(!hasCode||code&&code.name===(c.codeCredential??c.credential))
  const form=useRef<HTMLFormElement>(null)
  async function answer(deny=false,hours?:number){
    if(busy||!form.current)return
    const data=new FormData(form.current)
    const value=(name:string)=>data.get(name)||undefined
    const body=deny?{action:'deny'}:{action:'fill',hours,login:selected(main),totp:selected(code),
      username:value('username'),password:value('password'),code:value('code'),saveAs:value('saveAs')}
    set(true)
    try{
      await writeLogin({id:c.id,...body})
      report(t(deny?'loginSite.denied':'loginSite.filled'))
    }catch(e){
      const reason=(e as {serverError?:string}).serverError??'after'
      report(reason.startsWith('form:')?t('loginSite.form')+' '+reason.slice(5):
        t('loginSite.'+reason as 'loginSite.changed',{defaultValue:t('loginSite.changed')}))
    }finally{form.current?.reset();set(false);refreshLogin()}
  }
  const select=(kind:Choice['kind'],value:Choice|undefined,onChange:(s:string)=>void)=>
    c.choices.some(x=>x.kind===kind)&&<label>{t(kind==='login'?'loginSite.credential':'loginSite.otp')}
      <select disabled={busy} value={value?.id??''} onChange={e=>onChange(e.target.value)}>
        <option value="">{t('loginSite.type')}</option>
        {c.choices.filter(x=>x.kind===kind).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}
      </select>
    </label>
  return <fieldset className="browser-file-card browser-login" data-dock="🔐">
    <legend className="dock-title">{t('loginSite.title')} · {[project,engine,tab&&tab!==c.engine?tab:null].filter(Boolean).join(' · ')}</legend>
    {vault&&<Vault close={()=>{open(false);refreshLogin()}}/>}
    <form ref={form} autoComplete="off" onKeyDown={e=>{e.stopPropagation();if(e.key==='Enter'&&e.target instanceof HTMLInputElement)e.preventDefault()}}
      onSubmit={e=>{e.preventDefault();void answer(false,Number((e.nativeEvent as SubmitEvent).submitter?.getAttribute('value'))||undefined)}}>
      <div className="browser-login-fields">
        <strong dir="ltr">{c.display}</strong>{c.display!==c.origin&&<code dir="ltr">{c.origin}</code>}
        <p>{c.source==='replay'&&t('loginSite.replay')+' · '}{t(c.submit?'loginSite.submit':'loginSite.fill')} · {c.fields.map(k=>t('loginSite.'+k as 'loginSite.username')).join(', ')}</p>
        {(c.credential||c.codeCredential)&&<p>{t('loginSite.requested')} <bdi>{[c.credential,c.codeCredential].filter(Boolean).join(' · ')}</bdi></p>}
        {c.vault==='locked'&&<button type="button" onClick={()=>open(true)}>{t('loginSite.unlock')}</button>}
        {hasLogin&&select('login',main,login)}
        {hasCode&&select('totp',code,otp)}
        {c.fields.filter(k=>k==='code'?!code:!main).map(k=><label key={k}>{t('loginSite.'+k as 'loginSite.username')}
          <input type="password" data-paste-policy="private" required name={k} maxLength={8192} spellCheck={false}
            autoComplete="off" disabled={busy} /></label>)}
        {hasLogin&&!main&&c.vault==='open'&&<>
          <label><input type="checkbox" checked={save} onChange={e=>keep(e.target.checked)}/>{t('loginSite.save')}</label>
          {save&&<>{(['username','password'] as const).filter(k=>!c.fields.includes(k)).map(k=>
            <label key={k}>{t('loginSite.'+k as 'loginSite.username')}<input type="password" data-paste-policy="private" name={k} required maxLength={8192} autoComplete="off"/></label>)}
            <label>{t('loginSite.credential')}<input data-paste-policy="private" required name="saveAs" pattern="[A-Za-z][A-Za-z0-9_.\-]{0,63}" maxLength={64}/></label></>}
        </>}
        <small>{t('loginSite.warning')}</small>
      </div>
      <footer><button disabled={busy}>{t('loginSite.once')}</button>
        {remember&&[1,8].map(h=><button className="ghost" key={h} disabled={busy} value={h}>{t('loginSite.hours',{h})}</button>)}
        <button className="ghost" type="button" disabled={busy} onClick={()=>void answer(true)}>{t('loginSite.deny')}</button></footer>
    </form>
  </fieldset>
}
export function LoginRequests({projectId,engine,tabId}:{projectId?:number;engine?:string;tabId?:string}){
  const rows=useLogins()
  const [message,report]=useState('')
  return <>{message&&<div role="status" className="browser-login-result">{message}<button className="ghost" onClick={()=>report('')}>×</button></div>}
    {rows.filter(c=>!projectId||c.projectId===projectId&&c.engine===engine&&c.tabId===tabId)
      .map(c=><Card key={c.id} card={c} report={report}/>)}</>
}

export function LoginKey({projectId,engine,tabId}:{projectId:number;engine:string;tabId?:string}){
  const {t}=useTranslation()
  const admin=useStore(s=>s.me?.isAdmin)
  const pending=useLogins().some(c=>c.projectId===projectId&&c.engine===engine&&c.tabId===tabId)
  const [error,fail]=useState(''),[busy,set]=useState(false)
  if(!admin||pending)return null
  const start=async()=>{
    if(busy)return
    set(true);fail('')
    try{
      await req('/api/projects/'+projectId+'/terminals/'+encodeURIComponent(engine)+'/browser/login',
        {method:'POST',redirect:'error',cache:'no-store',body:JSON.stringify({tabId})})
      refreshLogin()
    }catch(e){
      const reason=(e as {serverError?:string}).serverError??'changed'
      fail(reason.startsWith('form:')?t('loginSite.form')+' '+reason.slice(5):
        t('loginSite.'+reason as 'loginSite.changed',{defaultValue:t('loginSite.changed')}))
    }finally{set(false)}
  }
  return <>
    <button type="button" disabled={busy} className="ghost browser-meta__btn browser-login-key" onClick={()=>void start()}
      aria-label={t('loginSite.title')} title={t('loginSite.title')}>
      <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="2" aria-hidden="true">
        <path d="M10 12a6 6 0 1 1 3 3l-2 2H8v3H5l-2 2H2v-4z"/><circle cx="17" cy="7" r="1"/>
      </svg>
    </button>
    {error&&<span role="alert">{error}</span>}
  </>
}
