import {useEffect,useState} from 'react'
import {create} from 'zustand'
import {useTranslation} from 'react-i18next'
import type {BudgetNotice} from '../../../shared/finance'
import {req} from '../api'
import {useStore} from '../store'
import {budgetCycle} from '../budgetCycle'

const path='/api/usage/finance'
const inbox=create<{owner?:number;items:BudgetNotice[]}>(()=>({items:[]}))
const none:BudgetNotice[]=[]
const key=(a:BudgetNotice)=>a.id+'/'+a.cycle+'/'+a.level+'/'+(a.scope??0)
export function useBudgetNotices(sync=false){
  const owner=useStore(s=>s.authStatus==='ready'&&(!s.me||s.me.isAdmin)?s.me?.id??0:undefined)
  const {t}=useTranslation()
  useEffect(()=>{
    if(!sync||owner===undefined)return
    let controller:AbortController
    const check=async()=>{
      controller?.abort()
      controller=new AbortController()
      const {signal}=controller
      try{
        const response=await req<BudgetNotice[]>(path+'/alerts',{signal,cache:'no-store'})
        if(signal.aborted||!Array.isArray(response))return
        const items=response.filter(a=>a.decision)
        const prev=inbox.getState()
        if(prev.owner!==owner||JSON.stringify(items)!==JSON.stringify(prev.items))inbox.setState({owner,items})
        if('Notification' in window&&Notification.permission==='granted'){
          for(const a of response.slice(0,10)){
            const tag='finance/'+owner+'/'+key(a)
            if(localStorage.getItem(tag))continue
            localStorage.setItem(tag,'1')
            new Notification('Claudinei',{tag,body:t('finance.alert',a)})
          }
        }
      }catch{if(!signal.aborted)inbox.setState({items:[]})}
    }
    void check()
    const id=setInterval(check,60000)
    window.addEventListener('finance:alert',check)
    return ()=>{clearInterval(id);controller?.abort();window.removeEventListener('finance:alert',check);inbox.setState({owner:undefined,items:[]})}
  },[owner,sync,t])
  return inbox(s=>owner!==undefined&&s.owner===owner?s.items:none)
}
export function BudgetRows({items}:{items:BudgetNotice[]}){
  const {t,i18n}=useTranslation()
  const [busy,set]=useState(false),[failed,fail]=useState(false)
  async function decide(a:BudgetNotice,allow:boolean){
    if(busy)return
    set(true);fail(false)
    try{await req(path,{method:'POST',body:JSON.stringify({action:'decide',id:a.id,cycle:a.cycle,scope:a.scope,allow})})}
    catch{fail(true)}
    finally{window.dispatchEvent(new Event('finance:alert'));set(false)}
  }
  return <>{items.map(a=><li className="finance-notice" key={key(a)}>
    <div><strong>{t('finance.alert',a)}</strong><small>{budgetCycle(a.cycle,i18n.language,t)}</small></div>
    <div className="finance-notice__actions">
      <button disabled={busy} className="ghost" onClick={()=>void decide(a,false)}>{t('finance.hold')}</button>
      <button disabled={busy} onClick={()=>void decide(a,true)}>{t('finance.allow')}</button>
    </div>
    {failed&&<small role="alert">{t('finance.fail')}</small>}
  </li>)}</>
}
