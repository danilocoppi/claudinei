import {watchPending} from '../watchPending'
import {useEffect} from 'react'
import {create} from 'zustand'
import {useStore} from '../store'
import {req} from '../api'
import type {LoginCard} from '../../../shared/browser-login'
export const useLogins=create<LoginCard[]>(()=>[])
export const refreshLogin=()=>window.dispatchEvent(new Event('browser_access'))
export const writeLogin=<T,>(body:object,signal?:AbortSignal)=>req<T>('/api/browser-login',{
  method:'POST',body:JSON.stringify(body),cache:'no-store',redirect:'error',signal})
export function useLoginSync(){
  const owner=useStore(s=>s.authStatus==='ready'&&s.me?.isAdmin?s.me.id:null)
  useEffect(()=>{
    if(owner===null)return
    // sessions_snapshot dispara browser_access, inclusive na reconexão.
    const stop=watchPending(['browser_access','vault:state'],
      signal=>writeLogin<LoginCard[]>({action:'list'},signal),
      rows=>{if(rows===undefined||Array.isArray(rows))useLogins.setState(rows??[],true)},1500)
    return ()=>{stop();useLogins.setState([],true)}
  },[owner])
}
