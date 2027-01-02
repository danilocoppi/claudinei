import {useEffect} from 'react'
import {create} from 'zustand'
import type {FlowNotice} from '../../shared/workflows'
import {req} from './api'
import {useStore} from './store'
import {notifyWorkflow} from './notifications'
import {offerReply,replyFor} from './workflowNotification'

export const useWorkflowInbox=create<{quick?:boolean;owner?:number;items:FlowNotice[];open?:string;notice?:'ok'|'changed'|'offline'}>(()=>({items:[]}))
const empty:FlowNotice[]=[]
export function useWorkflowNotices(){
  const owner=useStore(s=>s.authStatus==='ready'&&s.me?.isAdmin?s.me.id:undefined)
  return useWorkflowInbox(s=>owner&&s.owner===owner?s.items:empty)
}
export const refreshWorkflows=()=>window.dispatchEvent(new Event('claudinei:workflows'))

export function useWorkflowSync(){
  const owner=useStore(s=>s.authStatus==='ready'&&s.me?.isAdmin?s.me.id:undefined)
  useEffect(()=>{
    if(!owner)return
    let timer:ReturnType<typeof setTimeout>,request:AbortController|undefined,cursor=''
    let previous=new Set<string>()
    let alert:{key:string;revision:number;close:()=>void}|undefined
    const sync=async()=>{
      clearTimeout(timer)
      request?.abort()
      request=new AbortController()
      const {signal}=request
      try{
        const result=await req<{cursor:string;items?:FlowNotice[]}>('/api/workflows/pending?since='+encodeURIComponent(cursor),
          {signal,cache:'no-store'})
        if(signal.aborted||!Array.isArray(result.items))return
        const items=result.items
        cursor=result.cursor
        const fresh=items.find(x=>!previous.has(x.key))
        previous=new Set(items.map(x=>x.key))
        const prior=useWorkflowInbox.getState()
        const changed=prior.open&&!previous.has(prior.open)
        useWorkflowInbox.setState({owner,items,open:changed?undefined:prior.open,notice:changed?'changed':prior.notice})
        const current=items.find(x=>alert?.key===x.key)
        if(alert&&(!prior.quick||!current||!('decision' in current)||current.decision.revision!==alert.revision)){
          alert.close();alert=undefined
        }
        if(fresh){
          const live=()=>{
            const app=useStore.getState()
            return app.authStatus==='ready'&&app.me?.id===owner&&app.me.isAdmin&&previous.has(fresh.key)
          }
          const open=()=>{
            if(!live())return
            useStore.getState().openDashboard()
            useWorkflowInbox.setState({open:fresh.key})
          }
          const project=useStore.getState().projects.find(p=>p.id===fresh.project)
          if(!prior.quick||!project||!('decision' in fresh)){notifyWorkflow(open);return}
          alert?.close()
          alert={key:fresh.key,revision:fresh.decision.revision,close:offerReply(fresh,project.name,open,async(choices,index)=>{
            const active=useWorkflowInbox.getState()
            if(!live()||!active.quick||active.owner!==owner)return
            const answer=replyFor(fresh,active.items.find(i=>i.key===fresh.key),choices,index)
            if(!answer)return open()
            const finish=(notice:'ok'|'changed'|'offline')=>{
              if(notice!=='ok')open()
              const latest=useWorkflowInbox.getState()
              if(latest.owner===owner&&latest.open===fresh.key)
                useWorkflowInbox.setState({notice,open:notice==='ok'?undefined:fresh.key})
              refreshWorkflows()
            }
            try{
              await req('/api/projects/'+fresh.project+'/workflows?view=page',{method:'POST',body:JSON.stringify(answer)})
              finish('ok')
            }catch(e){finish((e as {status?:number}).status===409?'changed':'offline')}
          })}
        }
      }catch{
        if(!signal.aborted){cursor='';useWorkflowInbox.setState({items:[]})}
      }finally{
        if(!signal.aborted)timer=setTimeout(sync,5000)
      }
    }
    const unsubscribe=useWorkflowInbox.subscribe(({quick})=>{if(!quick&&alert){alert.close();alert=undefined}})
    window.addEventListener('claudinei:workflows',sync)
    window.addEventListener('focus',sync)
    void sync()
    return ()=>{
      request?.abort()
      clearTimeout(timer)
      unsubscribe()
      alert?.close()
      previous.clear()
      window.removeEventListener('focus',sync)
      window.removeEventListener('claudinei:workflows',sync)
      useWorkflowInbox.setState({items:[]},true)
    }
  },[owner])
}
