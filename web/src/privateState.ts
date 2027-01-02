import { watchPending } from './watchPending'
import { notifyPrivate } from './notifications'
import { create } from 'zustand'
import { useEffect } from 'react'
import { req } from './api'
import { useStore } from './store'

type Summary={localId:string;generation:string;state:string;expires:number}
// Só estado. Os campos pertencem ao diálogo montado, nunca a este store.
export const usePrivatePending=create<Record<string,string>>(()=>({}))
// Um aviso novo invalida uma leitura antiga. Falhas transitórias não
// invalidam o último retrato e a expiração independe da próxima resposta.
export function watchPrivate<T>(url:string,publish:(value:T|undefined)=>void,initialDelay=0){
  let expiry:ReturnType<typeof setTimeout>|undefined
  function update(value:T|undefined){
    clearTimeout(expiry)
    if(!Array.isArray(value))return publish(value)
    const now=Date.now()
    const live=value.filter(c=>c.state!=='pending'||c.expires>now)
    const next=Math.min(...live.filter(c=>c.state==='pending').map(c=>c.expires))
    if(Number.isFinite(next))expiry=setTimeout(()=>update(live as T),Math.min(next-now,2147483647))
    publish(live as T)
  }
  const stop=watchPending(['claudinei:private'],signal=>req<T>(url,{signal,cache:'no-store'}),update,initialDelay)
  return ()=>{stop();clearTimeout(expiry)}
}

export function usePrivateSync(waitForSnapshot=false) {
  const owner=useStore(s=>s.authStatus==='ready'&&s.me?.isAdmin?s.me.id:undefined)
  useEffect(()=>{
    if(!owner)return
    let previous=new Set<string>()
    // O primeiro instantâneo também avisa. Consultar por HTTP se ele demorar.
    const stop=watchPrivate<Summary[]>('/api/private?summary=1',rows=>{
      const pending=(rows??[]).filter(c=>c.state==='pending')
      const keys=pending.map(c=>JSON.stringify([c.localId,c.generation,c.expires]))
      usePrivatePending.setState(Object.fromEntries(pending.map(c=>[c.localId,c.generation])),true)
      if(keys.some(k=>!previous.has(k)))notifyPrivate()
      previous=new Set(keys)
    },waitForSnapshot?1500:0)
    return ()=>{stop();usePrivatePending.setState({},true)}
  },[owner,waitForSnapshot])
}
export function useHasPrivate(id?:string) {
  const generation=useStore(s=>id&&s.me?.isAdmin?s.sessions[id]?.generation:undefined)
  return usePrivatePending(p=>!!id&&!!generation&&p[id]===generation)
}
