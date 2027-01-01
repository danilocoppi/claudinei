import {watchPending} from '../watchPending'
import {create} from 'zustand'
import {useEffect,useState} from 'react'
import {useTranslation} from 'react-i18next'
import {req} from '../api'
import {isAdminMe,useStore} from '../store'

type Ticket={callers?:{engine:string;tabId?:string}[];id:string;origin:string;projectId:number}
export const useSiteRequests=create<Ticket[]>(()=>[])
const refresh=()=>window.dispatchEvent(new Event('browser_access'))
export function useSiteSync(){
  const owner=useStore(s=>s.authStatus==='ready'&&isAdminMe(s.me)?s.me?.id??0:null)
  useEffect(()=>{
    if(owner==null)return
    // sessions_snapshot dispara browser_access, inclusive na reconexão.
    const stop=watchPending(['browser_access'],
      signal=>req<Ticket[]>('/api/browser-access',{signal,cache:'no-store'}),
      rows=>{if(rows===undefined||Array.isArray(rows))useSiteRequests.setState(rows??[],true)},1500)
    return ()=>{stop();useSiteRequests.setState([],true)}
  },[owner])
}
export function SiteRequests({projectId}:{projectId?:number}){
  const {t}=useTranslation()
  const requests=useSiteRequests()
  const tabs=useStore(s=>s.tabs)
  const engines=useStore(s=>s.engines)
  const projects=useStore(s=>s.projects)
  const [busy,set]=useState('')
  const [error,fail]=useState(false)
  async function answer(id:string,choice:string){
    set(id);fail(false)
    try{await req('/api/browser-access',{method:'POST',body:JSON.stringify({id,choice})})}
    catch{fail(true)}finally{set('');refresh()}
  }
  return <>{requests.filter(r=>!projectId||projectId===r.projectId).map(r=>
    <fieldset className="browser-file-card site-request" key={r.id} aria-live="polite">
      <legend>{[projects.find(p=>p.id===r.projectId)?.name,...(r.callers??[]).map(c=>{
        const tab=tabs[r.projectId]?.find(t=>c.tabId?t.tabId===c.tabId:t.engine===c.engine&&!t.extra)
        const motor=engines.find(e=>e.id===c.engine)?.label??c.engine
        return tab&&tab.name!==c.engine?motor+' · '+tab.name:motor
      })].filter(Boolean).join(' · ')}</legend>
      <p>{t('siteAccess.ask',{origin:r.origin}).split(r.origin).map((s,i)=><span key={i}>{!!i&&<strong>{r.origin}</strong>}{s}</span>)}</p>
      <footer>
      {(['allow','once','deny'] as const).map(choice=><button key={choice} disabled={!!busy}
        className={choice==='once'?'':'ghost'} onClick={()=>void answer(r.id,choice)}>
        {t(choice==='allow'?'siteAccess.always':choice==='once'?'siteAccess.once':'siteAccess.deny')}</button>)}
      </footer>
      {error&&<span role="alert">{t('motors.failed')}</span>}
    </fieldset>)}</>
}
