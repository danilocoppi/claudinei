import {sameAccess} from '../sameAccess'
import {useRef,useState} from 'react'
import {useTranslation} from 'react-i18next'
import {createPortal} from 'react-dom'
import {req} from '../api'
import {isAdminMe,useStore} from '../store'
import {useDialogKeys} from '../components/undo/useDialogKeys'
import '../pages/pages.css'

type Policy={omitted?:string[];limited?:boolean;save:boolean;mode:string;allow:string[];deny:string[];pending?:string;sites:{host:string;at:number}[]}
export function BrowserPolicy({projectId}:{projectId:number}){
  const {t,i18n}=useTranslation()
  const admin=useStore(s=>isAdminMe(s.me))
  const [value,set]=useState<Policy>()
  const [busy,wait]=useState(false)
  const [error,fail]=useState(false)
  const box=useRef<HTMLDivElement>(null)
  const [site,edit]=useState('')
  const close=()=>{edit('');set(undefined)}
  function rule(raw:string,action:'allow'|'deny'|'remove'){
    if(!value)return
    try{
      const u=new URL(raw)
      if(!/^https?:$/.test(u.protocol)||u.username||u.password||u.search||u.hash||u.pathname!=='/')throw Error()
      const allow=value.allow.filter(x=>x!==u.origin),deny=value.deny.filter(x=>x!==u.origin)
      if(action!=='remove')(action==='allow'?allow:deny).push(u.origin)
      set({...value,allow,deny})
      if(raw===site)edit('')
      fail(false)
    }catch{fail(true)}
  }
  const keys=useDialogKeys(box,close,!!value)
  if(!admin)return null
  async function load(save=false,forget?:string){
    wait(true);fail(false)
    const me=useStore.getState().me
    try{
      const data=await req<Policy>('/api/projects/'+projectId+'/browser-policy',save?{method:'PUT',body:JSON.stringify({...value,forget,allow:value?.allow.filter(Boolean),deny:value?.deny.filter(Boolean)})}:{})
      if(sameAccess(me,useStore.getState().me))set(data)
    }catch{fail(true)}finally{wait(false)}
  }
  return <>
    <button type="button" className="ghost browser-meta__btn" disabled={busy} onClick={()=>load()}>{t('siteAccess.title')}</button>
    {error&&!value&&<span role="alert">{t('motors.failed')}</span>}
    {value&&createPortal(<div className="pages-dialog-overlay">
      <div className="pages-dialog pages-settings" ref={box} role="dialog" aria-modal="true" tabIndex={-1} onKeyDown={keys} aria-label={t('siteAccess.title')}>
        <div className="pages-dialog__head"><h3>{t('siteAccess.title')}</h3><button className="ghost" onClick={close} aria-label={t('motors.close')}>×</button></div>
        <div className="pages-settings__body" style={{overflowWrap:'anywhere'}}>
          <label><input type="checkbox" checked={value.save} onChange={e=>set({...value,save:e.target.checked})}/> {t('siteAccess.save')}</label>
          <small>{t('siteAccess.info')}</small>
          <label>{t('siteAccess.agent')} <select value={value.mode} onChange={e=>set({...value,mode:e.target.value})}>
            <option value="none">{t('siteAccess.none')}</option><option value="view">{t('siteAccess.view')}</option><option value="act">{t('siteAccess.act')}</option>
          </select></label>
          {[...new Set([...value.allow,...value.deny])].map(url=><div className="site-rule" key={url}>
            <strong>{url}</strong>
            {(['allow','deny','remove'] as const).map(action=><button key={action}
              aria-pressed={action==='remove'?undefined:value[action].includes(url)}
              className={action==='remove'||!value[action].includes(url)?'ghost':''}
              onClick={()=>rule(url,action)}>{t(`siteAccess.${action}` as const)}</button>)}
          </div>)}
          <div className="site-rule">
            <input type="url" data-paste-policy="private" aria-label={t('siteAccess.add')} placeholder="https://example.org"
              value={site} onChange={e=>edit(e.target.value)}/>
            {(['allow','deny'] as const).map(action=><button className="ghost" key={action} disabled={!site.trim()}
              onClick={()=>rule(site,action)}>{t(`siteAccess.${action}` as const)}</button>)}
          </div>
          {value.limited&&<p role="alert">{t('siteAccess.limit')} {value.omitted?.join(', ')}</p>}
          <small>{t('siteAccess.warning')}</small>
          {error&&<span role="alert">{t('siteAccess.error')}</span>}
          <button disabled={busy} onClick={()=>load(true)}>{t('siteAccess.apply')}</button>
          {value.sites.map(s=><div key={s.host}>{s.host} · {new Date(s.at).toLocaleString(i18n.language)} <button disabled={busy} className="ghost" onClick={()=>load(true,s.host)}>{t('siteAccess.forget')}</button></div>)}
          {!!value.sites.length&&<button disabled={busy} className="ghost" onClick={()=>load(true,'*')}>{t('siteAccess.all')}</button>}
        </div>
      </div>
    </div>,document.body)}
  </>
}
